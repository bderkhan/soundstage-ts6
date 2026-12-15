/*
 * soundstage-loopback.exe - per-process WASAPI loopback capture for
 * Soundstage stream audio (Windows 10 2004+ / Windows 11, x64). MIT licence,
 * see native/LICENSES/soundstage-loopback.txt. Written for Soundstage after
 * the documented process-loopback API (ActivateAudioInterfaceAsync with
 * AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK), the approach of Microsoft's
 * MIT-licensed ApplicationLoopback sample.
 *
 * Usage (integers only; spawned by stream-audio.mjs without a shell):
 *   soundstage-loopback.exe --parent <pid> --hwnd <window handle>
 *       capture only the process tree that owns that window (INCLUDE mode);
 *       a window of Soundstage itself is refused (ERR_SELF)
 *   soundstage-loopback.exe --parent <pid> --exclude-pid <pid>
 *       capture everything except that process tree (EXCLUDE mode)
 *   soundstage-loopback.exe --selftest
 *       report the Windows build and API availability, then exit 0
 *
 * stdout: binary frames 'SSLB', uint32le frame count, then count x 2
 *         float32le samples (48 kHz, stereo, interleaved).
 * stderr: one status word per line: READY once capture runs, then at most
 *         one of ERR_ARGS ERR_SELF ERR_TARGET_GONE ERR_OS_TOO_OLD ERR_DENIED
 *         ERR_ACTIVATE ERR_INIT ERR_CAPTURE (ERR_ACTIVATE/ERR_INIT add an
 *         HRESULT). Nothing else: no titles, names or paths.
 * Stops when stdin closes, the parent process exits, or (INCLUDE mode) the
 * target process exits.
 */
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#ifndef NTDDI_VERSION
#define NTDDI_VERSION 0x0A000000
#endif
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <mmreg.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#ifndef AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
#define AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM 0x80000000
#endif
#ifndef AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
#define AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY 0x08000000
#endif
#include <avrt.h>
#include <tlhelp32.h>
#include <wchar.h>
#include <stdio.h>
#include <string.h>

/* Public ABI from audioclientactivationparams.h (Windows SDK 10.0.20348+),
 * which mingw-w64 does not ship yet. Same layout, local names. */
typedef enum { SS_ACTIVATION_TYPE_DEFAULT = 0, SS_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1 } SS_ACTIVATION_TYPE;
typedef enum { SS_LOOPBACK_INCLUDE_TARGET_PROCESS_TREE = 0, SS_LOOPBACK_EXCLUDE_TARGET_PROCESS_TREE = 1 } SS_LOOPBACK_MODE;
typedef struct { DWORD TargetProcessId; SS_LOOPBACK_MODE ProcessLoopbackMode; } SS_PROCESS_LOOPBACK_PARAMS;
typedef struct { SS_ACTIVATION_TYPE ActivationType; SS_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams; } SS_ACTIVATION_PARAMS;
#define SS_VIRTUAL_PROCESS_LOOPBACK L"VAD\\Process_Loopback"

/* Older mingw-w64 headers (e.g. 8.0 on Ubuntu 22.04) predate these two
 * mmdeviceapi.h COM interfaces. Provide the exact public COM ABI when absent. */
#ifndef __IActivateAudioInterfaceAsyncOperation_INTERFACE_DEFINED__
#define __IActivateAudioInterfaceAsyncOperation_INTERFACE_DEFINED__
typedef struct IActivateAudioInterfaceAsyncOperation IActivateAudioInterfaceAsyncOperation;
typedef struct IActivateAudioInterfaceAsyncOperationVtbl {
  HRESULT (STDMETHODCALLTYPE *QueryInterface)(IActivateAudioInterfaceAsyncOperation *, REFIID, void **);
  ULONG (STDMETHODCALLTYPE *AddRef)(IActivateAudioInterfaceAsyncOperation *);
  ULONG (STDMETHODCALLTYPE *Release)(IActivateAudioInterfaceAsyncOperation *);
  HRESULT (STDMETHODCALLTYPE *GetActivateResult)(IActivateAudioInterfaceAsyncOperation *, HRESULT *, IUnknown **);
} IActivateAudioInterfaceAsyncOperationVtbl;
struct IActivateAudioInterfaceAsyncOperation {
  const IActivateAudioInterfaceAsyncOperationVtbl *lpVtbl;
};
#define IActivateAudioInterfaceAsyncOperation_Release(This) (This)->lpVtbl->Release(This)
#define IActivateAudioInterfaceAsyncOperation_GetActivateResult(This, r, o) (This)->lpVtbl->GetActivateResult(This, r, o)
#endif
#ifndef __IActivateAudioInterfaceCompletionHandler_INTERFACE_DEFINED__
#define __IActivateAudioInterfaceCompletionHandler_INTERFACE_DEFINED__
typedef struct IActivateAudioInterfaceCompletionHandler IActivateAudioInterfaceCompletionHandler;
typedef struct IActivateAudioInterfaceCompletionHandlerVtbl {
  HRESULT (STDMETHODCALLTYPE *QueryInterface)(IActivateAudioInterfaceCompletionHandler *, REFIID, void **);
  ULONG (STDMETHODCALLTYPE *AddRef)(IActivateAudioInterfaceCompletionHandler *);
  ULONG (STDMETHODCALLTYPE *Release)(IActivateAudioInterfaceCompletionHandler *);
  HRESULT (STDMETHODCALLTYPE *ActivateCompleted)(IActivateAudioInterfaceCompletionHandler *, IActivateAudioInterfaceAsyncOperation *);
} IActivateAudioInterfaceCompletionHandlerVtbl;
struct IActivateAudioInterfaceCompletionHandler {
  const IActivateAudioInterfaceCompletionHandlerVtbl *lpVtbl;
};
#endif

typedef HRESULT (WINAPI *ActivateFn)(LPCWSTR, REFIID, PROPVARIANT *, IActivateAudioInterfaceCompletionHandler *, IActivateAudioInterfaceAsyncOperation **);
typedef LONG (WINAPI *RtlGetVersionFn)(OSVERSIONINFOW *);

static const GUID SS_IID_IUnknown = {0x00000000, 0x0000, 0x0000, {0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
static const GUID SS_IID_IAgileObject = {0x94ea2b94, 0xe9cc, 0x49e0, {0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90}};
static const GUID SS_IID_IAudioClient = {0x1CB9AD4C, 0xDBFA, 0x4c32, {0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}};
static const GUID SS_IID_IAudioCaptureClient = {0xC8ADBD64, 0xE71E, 0x48a0, {0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17}};
static const GUID SS_IID_IActivateAudioInterfaceCompletionHandler = {0x41D949AB, 0x9862, 0x444A, {0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB}};

enum { EXIT_OK = 0, EXIT_ARGS = 2, EXIT_OS = 3, EXIT_SELF = 4, EXIT_GONE = 5, EXIT_ACTIVATE = 6, EXIT_DENIED = 7, EXIT_INIT = 8, EXIT_CAPTURE = 9 };
#define RATE 48000
#define CHANNELS 2
#define MAX_PACKET 4800 /* frames; stream-audio.mjs refuses larger packets */

static HANDLE out_handle, err_handle, stop_event;

static void status(const char *word, HRESULT hr, int with_hr) {
  char line[64];
  int length = with_hr ? snprintf(line, sizeof line, "%s 0x%08lx\n", word, (unsigned long)hr) : snprintf(line, sizeof line, "%s\n", word);
  DWORD written;
  if (length > 0) WriteFile(err_handle, line, (DWORD)length, &written, NULL);
}

static int fail(const char *word, int code) { status(word, S_OK, 0); return code; }

/* ---------- completion handler (agile, static lifetime) ---------- */
typedef struct {
  IActivateAudioInterfaceCompletionHandler iface;
  HANDLE done;
  HRESULT hr;
  IAudioClient *client;
} Handler;

static HRESULT STDMETHODCALLTYPE handler_query(IActivateAudioInterfaceCompletionHandler *self, REFIID riid, void **out) {
  if (!out) return E_POINTER;
  if (IsEqualIID(riid, &SS_IID_IUnknown) || IsEqualIID(riid, &SS_IID_IAgileObject) ||
      IsEqualIID(riid, &SS_IID_IActivateAudioInterfaceCompletionHandler)) {
    *out = self;
    return S_OK;
  }
  *out = NULL;
  return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE handler_addref(IActivateAudioInterfaceCompletionHandler *self) { (void)self; return 2; }
static ULONG STDMETHODCALLTYPE handler_release(IActivateAudioInterfaceCompletionHandler *self) { (void)self; return 1; }
static HRESULT STDMETHODCALLTYPE handler_completed(IActivateAudioInterfaceCompletionHandler *self, IActivateAudioInterfaceAsyncOperation *operation) {
  Handler *handler = (Handler *)self;
  HRESULT activated = E_FAIL;
  IUnknown *unknown = NULL;
  HRESULT hr = IActivateAudioInterfaceAsyncOperation_GetActivateResult(operation, &activated, &unknown);
  if (SUCCEEDED(hr)) hr = activated;
  if (SUCCEEDED(hr) && unknown) hr = IUnknown_QueryInterface(unknown, &SS_IID_IAudioClient, (void **)&handler->client);
  else if (SUCCEEDED(hr)) hr = E_NOINTERFACE;
  if (unknown) IUnknown_Release(unknown);
  handler->hr = hr;
  SetEvent(handler->done);
  return S_OK;
}
static IActivateAudioInterfaceCompletionHandlerVtbl handler_vtbl = {handler_query, handler_addref, handler_release, handler_completed};

/* ---------- arguments ---------- */
static int number(const wchar_t *text, unsigned long long max, unsigned long long *value) {
  if (!text || !*text || wcslen(text) > 20) return 0;
  for (const wchar_t *c = text; *c; c++) if (*c < L'0' || *c > L'9') return 0;
  wchar_t *end = NULL;
  unsigned long long parsed = wcstoull(text, &end, 10);
  if (!end || *end || parsed == 0 || parsed > max) return 0;
  *value = parsed;
  return 1;
}

static DWORD windows_build(void) {
  OSVERSIONINFOW info;
  memset(&info, 0, sizeof info);
  info.dwOSVersionInfoSize = sizeof info;
  RtlGetVersionFn get = (RtlGetVersionFn)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion");
  return get && get(&info) == 0 ? info.dwBuildNumber : 0;
}

static ActivateFn activate_function(void) {
  HMODULE module = LoadLibraryExW(L"mmdevapi.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  return module ? (ActivateFn)(void *)GetProcAddress(module, "ActivateAudioInterfaceAsync") : NULL;
}

/* ---------- process tree ---------- */
/* Parent of pid from a snapshot, or 0. */
static DWORD parent_of(HANDLE snapshot, DWORD pid) {
  PROCESSENTRY32W entry;
  entry.dwSize = sizeof entry;
  if (!Process32FirstW(snapshot, &entry)) return 0;
  do { if (entry.th32ProcessID == pid) return entry.th32ParentProcessID; } while (Process32NextW(snapshot, &entry));
  return 0;
}
/* Is pid the ancestor or pid itself (bounded walk; PIDs can be reused). */
static int in_tree(DWORD pid, DWORD ancestor) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return pid == ancestor;
  int found = 0;
  for (int depth = 0; pid && depth < 64; depth++) {
    if (pid == ancestor) { found = 1; break; }
    DWORD next = parent_of(snapshot, pid);
    if (next == pid) break;
    pid = next;
  }
  CloseHandle(snapshot);
  return found;
}

/* Full image path of pid into path (MAX_PATH wide chars); 0 if unknown. */
static int image_of(DWORD pid, wchar_t *path) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return 0;
  DWORD size = MAX_PATH;
  int ok = QueryFullProcessImageNameW(process, 0, path, &size) != 0;
  CloseHandle(process);
  return ok;
}
static int ends_with_frame_host(DWORD pid) {
  wchar_t path[MAX_PATH];
  if (!image_of(pid, path)) return 0;
  const wchar_t *name = wcsrchr(path, L'\\');
  return _wcsicmp(name ? name + 1 : path, L"ApplicationFrameHost.exe") == 0;
}
/* Soundstage itself: the parent, or one of its descendants running the
 * same executable (renderers, audio service, pop-outs). An app Soundstage
 * merely started (say, a browser for a link) is not Soundstage. Unknown
 * images inside the tree count as Soundstage (refuse rather than echo). */
static int is_soundstage(DWORD pid, DWORD parent) {
  if (pid == parent || pid == GetCurrentProcessId()) return 1;
  if (!in_tree(pid, parent)) return 0;
  wchar_t mine[MAX_PATH], theirs[MAX_PATH];
  if (!image_of(parent, mine) || !image_of(pid, theirs)) return 1;
  return _wcsicmp(mine, theirs) == 0;
}
typedef struct { DWORD host; DWORD found; } ChildSearch;
static BOOL CALLBACK child_window(HWND child, LPARAM param) {
  ChildSearch *search = (ChildSearch *)param;
  DWORD pid = 0;
  GetWindowThreadProcessId(child, &pid);
  if (pid && pid != search->host) { search->found = pid; return FALSE; }
  return TRUE;
}
/* The process that plays a window's sound. UWP windows belong to
 * ApplicationFrameHost; their content (CoreWindow) is a child window owned
 * by the app's own process. */
static DWORD window_process(HWND window) {
  DWORD pid = 0;
  if (!IsWindow(window)) return 0;
  GetWindowThreadProcessId(window, &pid);
  if (pid && ends_with_frame_host(pid)) {
    ChildSearch search = {pid, 0};
    EnumChildWindows(window, child_window, (LPARAM)&search);
    if (search.found) pid = search.found;
  }
  return pid;
}

/* ---------- output ---------- */
static float silence[MAX_PACKET * CHANNELS];

static int write_all(const void *data, DWORD size) {
  const char *bytes = (const char *)data;
  while (size) {
    DWORD written = 0;
    if (!WriteFile(out_handle, bytes, size, &written, NULL) || !written) return 0;
    bytes += written;
    size -= written;
  }
  return 1;
}
static int write_frames(const float *samples, UINT32 frames) {
  while (frames) {
    UINT32 part = frames > MAX_PACKET ? MAX_PACKET : frames;
    unsigned char header[8] = {'S', 'S', 'L', 'B', (unsigned char)(part & 0xff), (unsigned char)((part >> 8) & 0xff),
                               (unsigned char)((part >> 16) & 0xff), (unsigned char)((part >> 24) & 0xff)};
    if (!write_all(header, sizeof header) || !write_all(samples ? (const void *)samples : (const void *)silence, part * CHANNELS * sizeof(float))) return 0;
    if (samples) samples += part * CHANNELS;
    frames -= part;
  }
  return 1;
}

/* stdin closing (main ended us or died) stops capture. */
static DWORD WINAPI watch_stdin(void *unused) {
  (void)unused;
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  char byte;
  DWORD read = 0;
  while (ReadFile(input, &byte, 1, &read, NULL) && read) { /* ignore input */ }
  SetEvent(stop_event);
  return 0;
}

static int selftest(void) {
  DWORD build = windows_build();
  int present = activate_function() != NULL;
  char line[160];
  int length = snprintf(line, sizeof line, "SELFTEST ok build=%lu activate=%s process-loopback=%s frame=%u\n", (unsigned long)build,
                        present ? "present" : "missing", present && build >= 19041 ? "expected" : "unlikely", (unsigned)sizeof(SS_ACTIVATION_PARAMS));
  DWORD written;
  WriteFile(out_handle, line, (DWORD)length, &written, NULL);
  return sizeof(SS_ACTIVATION_PARAMS) == 12 ? EXIT_OK : EXIT_INIT;
}

int wmain(int argc, wchar_t **argv) {
  out_handle = GetStdHandle(STD_OUTPUT_HANDLE);
  err_handle = GetStdHandle(STD_ERROR_HANDLE);
  unsigned long long parent = 0, hwnd = 0, exclude = 0;
  for (int i = 1; i < argc; i++) {
    if (!wcscmp(argv[i], L"--selftest") && argc == 2) return selftest();
    if (i + 1 >= argc) return fail("ERR_ARGS", EXIT_ARGS);
    if (!wcscmp(argv[i], L"--parent") && !parent && number(argv[i + 1], 0xFFFFFFFFull, &parent)) i++;
    else if (!wcscmp(argv[i], L"--hwnd") && !hwnd && !exclude && number(argv[i + 1], 0xFFFFFFFFFFFFull, &hwnd)) i++;
    else if (!wcscmp(argv[i], L"--exclude-pid") && !exclude && !hwnd && number(argv[i + 1], 0xFFFFFFFFull, &exclude)) i++;
    else return fail("ERR_ARGS", EXIT_ARGS);
  }
  if (!parent || (!hwnd && !exclude)) return fail("ERR_ARGS", EXIT_ARGS);

  HANDLE parent_process = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)parent);
  if (!parent_process) return fail("ERR_ARGS", EXIT_ARGS);
  DWORD target = (DWORD)exclude;
  SS_LOOPBACK_MODE mode = SS_LOOPBACK_EXCLUDE_TARGET_PROCESS_TREE;
  HANDLE target_process = NULL;
  if (hwnd) {
    target = window_process((HWND)(ULONG_PTR)hwnd);
    if (!target) return fail("ERR_TARGET_GONE", EXIT_GONE);
    /* Soundstage never captures itself: that is the call. INCLUDE mode
     * takes the target's whole process tree, so a target that Soundstage
     * descends from (for example the shell that started it) is refused too. */
    if (is_soundstage(target, (DWORD)parent) || in_tree((DWORD)parent, target)) return fail("ERR_SELF", EXIT_SELF);
    mode = SS_LOOPBACK_INCLUDE_TARGET_PROCESS_TREE;
    target_process = OpenProcess(SYNCHRONIZE, FALSE, target);
  }

  ActivateFn activate = activate_function();
  if (!activate) return fail("ERR_OS_TOO_OLD", EXIT_OS);
  stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  HANDLE watcher = CreateThread(NULL, 0, watch_stdin, NULL, 0, NULL);
  if (!stop_event || !watcher) return fail("ERR_INIT", EXIT_INIT);

  HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  if (FAILED(hr)) { status("ERR_INIT", hr, 1); return EXIT_INIT; }

  SS_ACTIVATION_PARAMS params;
  memset(&params, 0, sizeof params);
  params.ActivationType = SS_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = target;
  params.ProcessLoopbackParams.ProcessLoopbackMode = mode;
  PROPVARIANT variant;
  memset(&variant, 0, sizeof variant);
  variant.vt = VT_BLOB;
  variant.blob.cbSize = sizeof params;
  variant.blob.pBlobData = (BYTE *)&params;

  Handler handler = {{&handler_vtbl}, CreateEventW(NULL, TRUE, FALSE, NULL), E_FAIL, NULL};
  IActivateAudioInterfaceAsyncOperation *operation = NULL;
  if (!handler.done) return fail("ERR_INIT", EXIT_INIT);
  hr = activate(SS_VIRTUAL_PROCESS_LOOPBACK, &SS_IID_IAudioClient, &variant, &handler.iface, &operation);
  if (SUCCEEDED(hr)) hr = WaitForSingleObject(handler.done, 10000) == WAIT_OBJECT_0 ? handler.hr : HRESULT_FROM_WIN32(ERROR_TIMEOUT);
  if (operation) IActivateAudioInterfaceAsyncOperation_Release(operation);
  if (FAILED(hr) || !handler.client) {
    if (hr == E_ACCESSDENIED) return fail("ERR_DENIED", EXIT_DENIED);
    /* Process loopback needs Windows 10 2004 (build 19041) or later. */
    if (windows_build() < 19041) return fail("ERR_OS_TOO_OLD", EXIT_OS);
    status("ERR_ACTIVATE", hr, 1);
    return EXIT_ACTIVATE;
  }
  IAudioClient *client = handler.client;

  WAVEFORMATEX format;
  memset(&format, 0, sizeof format);
  format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
  format.nChannels = CHANNELS;
  format.nSamplesPerSec = RATE;
  format.wBitsPerSample = 32;
  format.nBlockAlign = CHANNELS * sizeof(float);
  format.nAvgBytesPerSec = RATE * format.nBlockAlign;
  hr = IAudioClient_Initialize(client, AUDCLNT_SHAREMODE_SHARED,
                               AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                                   AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                               200000 /* 20 ms */, 0, &format, NULL);
  HANDLE packet_ready = CreateEventW(NULL, FALSE, FALSE, NULL);
  IAudioCaptureClient *capture = NULL;
  if (SUCCEEDED(hr)) hr = packet_ready ? IAudioClient_SetEventHandle(client, packet_ready) : E_OUTOFMEMORY;
  if (SUCCEEDED(hr)) hr = IAudioClient_GetService(client, &SS_IID_IAudioCaptureClient, (void **)&capture);
  if (SUCCEEDED(hr)) hr = IAudioClient_Start(client);
  if (FAILED(hr)) { status("ERR_INIT", hr, 1); return EXIT_INIT; }

  DWORD task = 0;
  HANDLE mmcss = AvSetMmThreadCharacteristicsW(L"Pro Audio", &task);
  status("READY", S_OK, 0);

  HANDLE waits[4];
  DWORD count = 0;
  waits[count++] = stop_event;
  waits[count++] = parent_process;
  waits[count++] = packet_ready;
  const DWORD target_index = target_process ? count : MAXDWORD;
  if (target_process) waits[count++] = target_process;

  int code = EXIT_OK;
  for (;;) {
    DWORD signalled = WaitForMultipleObjects(count, waits, FALSE, 200);
    if (signalled == WAIT_OBJECT_0 || signalled == WAIT_OBJECT_0 + 1) break;
    if (target_index != MAXDWORD && signalled == WAIT_OBJECT_0 + target_index) { status("ERR_TARGET_GONE", S_OK, 0); code = EXIT_GONE; break; }
    if (signalled == WAIT_FAILED) { status("ERR_CAPTURE", S_OK, 0); code = EXIT_CAPTURE; break; }
    /* A packet event or the 200 ms timeout: drain whatever is queued. */
    UINT32 next = 0;
    int broken = 0;
    while (SUCCEEDED(hr = IAudioCaptureClient_GetNextPacketSize(capture, &next)) && next) {
      BYTE *data = NULL;
      UINT32 frames = 0;
      DWORD flags = 0;
      hr = IAudioCaptureClient_GetBuffer(capture, &data, &frames, &flags, NULL, NULL);
      if (FAILED(hr)) break;
      int ok = write_frames((flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data ? NULL : (const float *)data, frames);
      IAudioCaptureClient_ReleaseBuffer(capture, frames);
      if (!ok) { broken = 1; break; } /* main closed the pipe */
    }
    if (broken) break;
    if (FAILED(hr)) { status("ERR_CAPTURE", hr, 1); code = EXIT_CAPTURE; break; }
  }

  IAudioClient_Stop(client);
  if (mmcss) AvRevertMmThreadCharacteristics(mmcss);
  if (capture) IAudioCaptureClient_Release(capture);
  IAudioClient_Release(client);
  CoUninitialize();
  return code;
}
