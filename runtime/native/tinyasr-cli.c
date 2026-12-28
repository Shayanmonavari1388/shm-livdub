/*
 * tinyasr-cli - small command-line front end for Telegram TinyASR.
 *
 * Sh.M LiveDub runs this program for the light local speech model. It reads
 * one mono 16 kHz PCM16 WAV file, recognises it fully on this computer with
 * the TinyASR C API, and prints one JSON line: {"text":"...","language":"en"}
 *
 * TinyASR itself is GPL-3.0-or-later; see THIRD-PARTY.md next to this file.
 * This wrapper is part of Sh.M LiveDub by Shayan Monavari.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tinyasr.h"

static void die(const char *message) {
  fprintf(stderr, "tinyasr-cli: %s\n", message);
  exit(1);
}

static uint16_t read_u16(const unsigned char *p) {
  return (uint16_t)(p[0] | (p[1] << 8));
}

static uint32_t read_u32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
         ((uint32_t)p[3] << 24);
}

/* Read a mono 16 kHz PCM16 WAV file into float samples in [-1, 1]. */
static float *read_wav_pcm16(const char *path, size_t *out_count) {
  FILE *file = fopen(path, "rb");
  if (!file) die("cannot open the audio file");
  fseek(file, 0, SEEK_END);
  long size = ftell(file);
  fseek(file, 0, SEEK_SET);
  if (size < 44) die("audio file is too small");
  unsigned char *data = (unsigned char *)malloc((size_t)size);
  if (!data) die("out of memory");
  if (fread(data, 1, (size_t)size, file) != (size_t)size) die("cannot read the audio file");
  fclose(file);

  if (memcmp(data, "RIFF", 4) != 0 || memcmp(data + 8, "WAVE", 4) != 0) {
    die("audio file is not a WAV file");
  }
  int channels = 0;
  int sample_rate = 0;
  int bits = 0;
  const unsigned char *pcm = NULL;
  size_t pcm_bytes = 0;
  size_t offset = 12;
  while (offset + 8 <= (size_t)size) {
    const unsigned char *chunk = data + offset;
    uint32_t chunk_size = read_u32(chunk + 4);
    if (offset + 8 + chunk_size > (size_t)size) break;
    if (memcmp(chunk, "fmt ", 4) == 0 && chunk_size >= 16) {
      channels = read_u16(chunk + 10);
      sample_rate = (int)read_u32(chunk + 12);
      bits = read_u16(chunk + 22);
    } else if (memcmp(chunk, "data", 4) == 0) {
      pcm = chunk + 8;
      pcm_bytes = chunk_size;
    }
    offset += 8 + chunk_size + (chunk_size & 1);
  }
  if (!pcm || channels != 1 || sample_rate != 16000 || bits != 16) {
    die("audio must be mono 16 kHz PCM16 WAV");
  }
  size_t count = pcm_bytes / 2;
  float *samples = (float *)malloc(count * sizeof(float));
  if (!samples) die("out of memory");
  for (size_t i = 0; i < count; i++) {
    int16_t value = (int16_t)read_u16(pcm + i * 2);
    samples[i] = value / 32768.0f;
  }
  free(data);
  *out_count = count;
  return samples;
}

/* Growable text buffer for the recognised pieces. */
struct buffer {
  char *data;
  size_t length;
  size_t capacity;
};

static void buffer_add(struct buffer *buf, const char *text, size_t length) {
  if (buf->length + length + 1 > buf->capacity) {
    size_t next = buf->capacity ? buf->capacity * 2 : 1024;
    while (next < buf->length + length + 1) next *= 2;
    buf->data = (char *)realloc(buf->data, next);
    if (!buf->data) die("out of memory");
    buf->capacity = next;
  }
  memcpy(buf->data + buf->length, text, length);
  buf->length += length;
  buf->data[buf->length] = '\0';
}

static void buffer_add_utf8(struct buffer *buf, unsigned int codepoint) {
  char bytes[4];
  size_t length = 0;
  if (codepoint < 0x80) {
    bytes[length++] = (char)codepoint;
  } else if (codepoint < 0x800) {
    bytes[length++] = (char)(0xC0 | (codepoint >> 6));
    bytes[length++] = (char)(0x80 | (codepoint & 0x3F));
  } else if (codepoint < 0x10000) {
    bytes[length++] = (char)(0xE0 | (codepoint >> 12));
    bytes[length++] = (char)(0x80 | ((codepoint >> 6) & 0x3F));
    bytes[length++] = (char)(0x80 | (codepoint & 0x3F));
  } else {
    bytes[length++] = (char)(0xF0 | (codepoint >> 18));
    bytes[length++] = (char)(0x80 | ((codepoint >> 12) & 0x3F));
    bytes[length++] = (char)(0x80 | ((codepoint >> 6) & 0x3F));
    bytes[length++] = (char)(0x80 | (codepoint & 0x3F));
  }
  buffer_add(buf, bytes, length);
}

static int hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

/*
 * TinyASR returns ready pieces as a JSON array of {"text","start","end"}.
 * Append every text value, with JSON escapes decoded, to the transcript.
 */
static void collect_pieces(struct buffer *transcript, const char *json) {
  if (!json) return;
  const char *cursor = json;
  while ((cursor = strstr(cursor, "\"text\"")) != NULL) {
    cursor += 6;
    while (*cursor == ' ' || *cursor == ':' || *cursor == '\t') cursor++;
    if (*cursor != '"') continue;
    cursor++;
    if (transcript->length > 0 && transcript->data[transcript->length - 1] != ' ' &&
        transcript->data[transcript->length - 1] != '\n') {
      buffer_add(transcript, " ", 1);
    }
    while (*cursor && *cursor != '"') {
      if (*cursor == '\\' && cursor[1]) {
        cursor++;
        switch (*cursor) {
          case 'n': buffer_add(transcript, "\n", 1); break;
          case 't': buffer_add(transcript, "\t", 1); break;
          case 'r': break;
          case 'u': {
            unsigned int codepoint = 0;
            int ok = 1;
            for (int i = 1; i <= 4; i++) {
              int digit = hex_digit(cursor[i]);
              if (digit < 0) ok = 0;
              else codepoint = codepoint * 16 + (unsigned int)digit;
            }
            if (ok) {
              cursor += 4;
              /* Join a UTF-16 surrogate pair when one follows. */
              if (codepoint >= 0xD800 && codepoint <= 0xDBFF && cursor[1] == '\\' &&
                  cursor[2] == 'u') {
                unsigned int low = 0;
                int low_ok = 1;
                for (int i = 3; i <= 6; i++) {
                  int digit = hex_digit(cursor[i]);
                  if (digit < 0) low_ok = 0;
                  else low = low * 16 + (unsigned int)digit;
                }
                if (low_ok && low >= 0xDC00 && low <= 0xDFFF) {
                  codepoint = 0x10000 + ((codepoint - 0xD800) << 10) + (low - 0xDC00);
                  cursor += 6;
                }
              }
              buffer_add_utf8(transcript, codepoint);
            }
            break;
          }
          default: buffer_add(transcript, cursor, 1); break;
        }
        cursor++;
      } else {
        buffer_add(transcript, cursor, 1);
        cursor++;
      }
    }
    if (*cursor == '"') cursor++;
  }
}

static void print_json_string(const char *text) {
  putchar('"');
  for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
    if (*p == '"' || *p == '\\') {
      putchar('\\');
      putchar(*p);
    } else if (*p == '\n') {
      fputs("\\n", stdout);
    } else if (*p < 0x20) {
      printf("\\u%04x", *p);
    } else {
      putchar(*p);
    }
  }
  putchar('"');
}

int main(int argc, char **argv) {
  const char *model_path = NULL;
  const char *vad_path = NULL;
  const char *language = "en";
  const char *audio_path = NULL;
  unsigned int threads = 4;
  unsigned int beam = 4;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--version") == 0) {
      printf("tinyasr-cli 1.0.0 (TinyASR API %u)\n", tinyasr_version());
      return 0;
    }
    if (strcmp(argv[i], "--help") == 0 || strcmp(argv[i], "-h") == 0) {
      printf("usage: tinyasr-cli --model en-fa.tzf --vad silero_vad.onnx "
             "--language en|fa [--threads N] [--beam N] audio.wav\n");
      return 0;
    }
    if (strcmp(argv[i], "--model") == 0 && i + 1 < argc) model_path = argv[++i];
    else if (strcmp(argv[i], "--vad") == 0 && i + 1 < argc) vad_path = argv[++i];
    else if (strcmp(argv[i], "--language") == 0 && i + 1 < argc) language = argv[++i];
    else if (strcmp(argv[i], "--threads") == 0 && i + 1 < argc) threads = (unsigned int)atoi(argv[++i]);
    else if (strcmp(argv[i], "--beam") == 0 && i + 1 < argc) beam = (unsigned int)atoi(argv[++i]);
    else if (argv[i][0] != '-') audio_path = argv[i];
    else die("unknown option");
  }
  if (!model_path || !vad_path || !audio_path) {
    die("usage: tinyasr-cli --model en-fa.tzf --vad silero_vad.onnx --language en|fa audio.wav");
  }

  size_t sample_count = 0;
  float *samples = read_wav_pcm16(audio_path, &sample_count);

  char error[512];
  error[0] = '\0';
  tinyasr_models *models = tinyasr_load_file(model_path, vad_path, error, sizeof(error));
  if (!models) {
    fprintf(stderr, "tinyasr-cli: cannot load the model: %s\n", error[0] ? error : "unknown error");
    return 1;
  }
  if (threads > 0) tinyasr_set_threads(models, threads);

  error[0] = '\0';
  tinyasr_file *file = tinyasr_file_new(models, language, beam, error, sizeof(error));
  if (!file) {
    fprintf(stderr, "tinyasr-cli: cannot start recognition: %s\n",
            error[0] ? error : "unknown error");
    tinyasr_free(models);
    return 1;
  }

  struct buffer transcript = {0};
  const size_t chunk = 16000; /* one second at a time */
  for (size_t offset = 0; offset < sample_count; offset += chunk) {
    size_t count = sample_count - offset;
    if (count > chunk) count = chunk;
    tinyasr_file_push(file, samples + offset, count);
    const char *pieces;
    while ((pieces = tinyasr_file_next(file)) != NULL) collect_pieces(&transcript, pieces);
  }
  tinyasr_file_finish(file);
  const char *pieces;
  while ((pieces = tinyasr_file_next(file)) != NULL) collect_pieces(&transcript, pieces);

  const char *used_language = tinyasr_file_lang(file);
  printf("{\"text\":");
  print_json_string(transcript.data ? transcript.data : "");
  printf(",\"language\":");
  print_json_string(used_language ? used_language : language);
  printf("}\n");

  free(transcript.data);
  free(samples);
  tinyasr_file_free(file);
  tinyasr_free(models);
  return 0;
}
