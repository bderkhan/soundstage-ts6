/*
 * soundstage-loopback.exe - per-process WASAPI loopback capture for
 * Soundstage stream audio (Windows 10 2004+ / Windows 11, x64). MIT licence,
 * see native/LICENSES/soundstage-loopback.txt. Written for Soundstage after
 * the documented process-loopback API (ActivateAudioInterfaceAsync with
 * AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK), the approach of Microsoft's
 * MIT-licensed ApplicationLoopback sample.
 *
 * Usage (integers only; spawned by stream-audio.mjs without a shell):
 *   soundstage-loopback.exe --parent <pid> --pid <pid> --started <time>
 *       capture only that app: the process and everything it started (INCLUDE
 *       mode; Windows has no narrower one). <time> is the process creation
 *       time from --list, so a reused process ID is refused
 *       (ERR_TARGET_GONE). Soundstage itself, and the Windows shell (whose
 *       tree is nearly every app), are refused (ERR_SELF). One helper per app.
 *   soundstage-loopback.exe --parent <pid> --exclude-pid <pid>
 *       capture everything except that process tree (EXCLUDE mode)
 *   soundstage-loopback.exe --parent <pid> --list
 *       capture nothing; report which apps have an audio session, and their
 *       levels, until stopped. Writes text lines to stdout (below).
 *   soundstage-loopback.exe --selftest
 *       report the Windows build and API availability, then exit 0
 *
 * stdout: binary frames 'SSLB', uint32le frame count, then count x 2
 *         float32le samples (48 kHz, stereo, interleaved).
 * stdout (--list): UTF-8 lines, fields separated by tabs:
 *         "APPS" n            the whole list follows (sent when it changes):
 *         "A" pid started under playing exe name     n times; pid is the app's
 *                             top process, under the pid of another listed app
 *                             whose tree it is in (or 0), name the product
 *                             name from the executable's version resource
 *         "L" pid:level ...   ten times a second, level 0-1000 (peak)
 *         "W" hwnd pid started exe name   answer to a window handle (decimal,
 *                             one per line) written to stdin; pid 0 if that
 *                             window has no app that may be captured
 *         Never window titles, never paths.
 * stderr: one status word per line: READY once capture runs, then at most
 *         one of ERR_ARGS ERR_SELF ERR_TARGET_GONE ERR_OS_TOO_OLD ERR_DENIED
 *         ERR_ACTIVATE ERR_INIT ERR_CAPTURE (ERR_ACTIVATE/ERR_INIT add an
 *         HRESULT). Nothing else: no titles, names or paths.
 * Stops when stdin closes, the parent process exits, or (INCLUDE mode) the
 * target process exits.
 *
 * version.dll (product names) is loaded at run time from System32 only: it is
 * a classic DLL planting target, so it is deliberately not an import.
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
#include <audiopolicy.h>
#ifndef AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
#define AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM 0x80000000
#endif
#ifndef AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
#define AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY 0x08000000
#endif
#include <avrt.h>
#include <tlhelp32.h>
#include <stdlib.h>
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

/* endpointvolume.h's IAudioMeterInformation, which mingw-w64 leaves
 * incomplete for C: the public COM ABI, down to the one method used. */
typedef struct SS_AudioMeter SS_AudioMeter;
typedef struct {
  HRESULT (STDMETHODCALLTYPE *QueryInterface)(SS_AudioMeter *, REFIID, void **);
  ULONG (STDMETHODCALLTYPE *AddRef)(SS_AudioMeter *);
  ULONG (STDMETHODCALLTYPE *Release)(SS_AudioMeter *);
  HRESULT (STDMETHODCALLTYPE *GetPeakValue)(SS_AudioMeter *, float *);
} SS_AudioMeterVtbl;
struct SS_AudioMeter { const SS_AudioMeterVtbl *lpVtbl; };

typedef HRESULT (WINAPI *ActivateFn)(LPCWSTR, REFIID, PROPVARIANT *, IActivateAudioInterfaceCompletionHandler *, IActivateAudioInterfaceAsyncOperation **);
typedef LONG (WINAPI *RtlGetVersionFn)(OSVERSIONINFOW *);

static const GUID SS_IID_IUnknown = {0x00000000, 0x0000, 0x0000, {0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
static const GUID SS_IID_IAgileObject = {0x94ea2b94, 0xe9cc, 0x49e0, {0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90}};
static const GUID SS_IID_IAudioClient = {0x1CB9AD4C, 0xDBFA, 0x4c32, {0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}};
static const GUID SS_IID_IAudioCaptureClient = {0xC8ADBD64, 0xE71E, 0x48a0, {0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17}};
static const GUID SS_IID_IActivateAudioInterfaceCompletionHandler = {0x41D949AB, 0x9862, 0x444A, {0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB}};

static const GUID SS_CLSID_MMDeviceEnumerator = {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const GUID SS_IID_IMMDeviceEnumerator = {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const GUID SS_IID_IAudioSessionManager2 = {0x77AA99A0, 0x1BD6, 0x484F, {0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F}};
static const GUID SS_IID_IAudioSessionControl2 = {0xBFB7FF88, 0x7239, 0x4FC9, {0x8F, 0xA2, 0x07, 0xC9, 0x50, 0xBE, 0x9C, 0x6D}};
static const GUID SS_IID_IAudioMeterInformation = {0xC02216F6, 0x8C67, 0x4B5B, {0x9D, 0x00, 0xD0, 0x08, 0xE7, 0x3E, 0x00, 0x64}};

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
static int in_tree_of(HANDLE snapshot, DWORD pid, DWORD ancestor) {
  for (int depth = 0; pid && depth < 64; depth++) {
    if (pid == ancestor) return 1;
    DWORD next = parent_of(snapshot, pid);
    if (next == pid) break;
    pid = next;
  }
  return 0;
}
static int in_tree(DWORD pid, DWORD ancestor) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return pid == ancestor;
  int found = in_tree_of(snapshot, pid, ancestor);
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
/* Creation time (100 ns units), or 0 if unknown. */
static unsigned long long started_of(DWORD pid) {
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return 0;
  FILETIME created, exited, kernel, user;
  int ok = GetProcessTimes(process, &created, &exited, &kernel, &user) != 0;
  CloseHandle(process);
  return ok ? ((unsigned long long)created.dwHighDateTime << 32) | created.dwLowDateTime : 0;
}
static const wchar_t *file_name(const wchar_t *path) {
  const wchar_t *name = wcsrchr(path, L'\\');
  return name ? name + 1 : path;
}
static int runs(DWORD pid, const wchar_t *exe) {
  wchar_t path[MAX_PATH];
  return image_of(pid, path) && _wcsicmp(file_name(path), exe) == 0;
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
/* May this process tree be captured as "one app"? Not Soundstage (the call),
 * not a tree Soundstage is in (for example the shell that started it), and
 * not the Windows shell: its tree is nearly everything the user runs. */
static int may_capture(DWORD pid, DWORD parent) {
  return pid && !is_soundstage(pid, parent) && !in_tree(parent, pid) && !runs(pid, L"explorer.exe");
}
/* The app a process belongs to: climb to the topmost ancestor that runs the
 * same executable (browsers and Electron apps play sound from a child
 * process). A WebView2 process belongs to the app that embeds it. A parent
 * created after its child is a reused process ID, not a parent. */
static DWORD app_of(HANDLE snapshot, DWORD pid) {
  wchar_t mine[MAX_PATH], above[MAX_PATH];
  if (!image_of(pid, mine)) return pid;
  for (int depth = 0; depth < 32; depth++) {
    DWORD parent = parent_of(snapshot, pid);
    if (!parent || parent == pid || !image_of(parent, above)) break;
    unsigned long long older = started_of(parent);
    if (!older || older > started_of(pid)) break;
    if (_wcsicmp(mine, above) != 0) {
      if (_wcsicmp(file_name(mine), L"msedgewebview2.exe") != 0) break;
      wcscpy(mine, above);
    }
    pid = parent;
  }
  return pid;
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
  if (pid && runs(pid, L"ApplicationFrameHost.exe")) {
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

/* stdin closing (main ended us or died) stops capture. --list also reads
 * window handles from it, one decimal number per line (window_asked holds
 * the newest one until the list loop answers). */
static volatile LONG64 window_asked;
static DWORD WINAPI watch_stdin(void *unused) {
  (void)unused;
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  char byte;
  DWORD read = 0;
  unsigned long long value = 0;
  while (ReadFile(input, &byte, 1, &read, NULL) && read) {
    if (byte >= '0' && byte <= '9' && value < 0xFFFFFFFFFFFFull) value = value * 10 + (unsigned)(byte - '0');
    else { if (byte == '\n' && value) InterlockedExchange64(&window_asked, (LONG64)value); value = 0; }
  }
  SetEvent(stop_event);
  return 0;
}

/* ---------- --list: apps with an audio session ---------- */
#define MAX_APPS 48
#define MAX_SESSIONS 128
typedef struct { DWORD pid, under; unsigned long long started; int playing; char exe[128], name[320]; } App;
typedef struct { DWORD pid; IAudioSessionControl *control; SS_AudioMeter *meter; } Session;
typedef DWORD (WINAPI *VersionSizeFn)(LPCWSTR, LPDWORD);
typedef BOOL (WINAPI *VersionInfoFn)(LPCWSTR, DWORD, DWORD, LPVOID);
typedef BOOL (WINAPI *VersionQueryFn)(LPCVOID, LPCWSTR, LPVOID *, PUINT);
static VersionSizeFn version_size;
static VersionInfoFn version_info;
static VersionQueryFn version_query;

/* One field of a line: UTF-8, no control characters. */
static void field(const wchar_t *text, char *out, int size) {
  int length = WideCharToMultiByte(CP_UTF8, 0, text, -1, out, size, NULL, NULL);
  if (!length) out[0] = 0;
  for (char *c = out; *c; c++) if ((unsigned char)*c < 32 || *c == 127) *c = ' ';
}
/* Product name ("FileDescription", first translation) or the file name. */
static void names_of(DWORD pid, App *app) {
  wchar_t path[MAX_PATH], found[128] = L"";
  app->exe[0] = app->name[0] = 0;
  if (!image_of(pid, path)) return;
  field(file_name(path), app->exe, sizeof app->exe);
  DWORD ignored, size = version_query ? version_size(path, &ignored) : 0;
  void *data = size && size < (1u << 20) ? malloc(size) : NULL;
  if (data && version_info(path, 0, size, data)) {
    struct { WORD language, codepage; } *translation = NULL;
    UINT bytes = 0;
    if (version_query(data, L"\\VarFileInfo\\Translation", (void **)&translation, &bytes) && bytes >= sizeof *translation) {
      wchar_t key[64], *text = NULL;
      swprintf(key, 64, L"\\StringFileInfo\\%04x%04x\\FileDescription", translation->language, translation->codepage);
      if (version_query(data, key, (void **)&text, &bytes) && text && bytes) { wcsncpy(found, text, 100); found[100] = 0; }
    }
  }
  free(data);
  const wchar_t *c = found;
  while (*c == L' ') c++;
  field(*c ? c : file_name(path), app->name, sizeof app->name);
}

static Session sessions[MAX_SESSIONS];
static int session_count;
static App apps[MAX_APPS], shown[MAX_APPS];
static int app_count, shown_count = -1;

static void drop_sessions(void) {
  for (int i = 0; i < session_count; i++) {
    if (sessions[i].meter) sessions[i].meter->lpVtbl->Release(sessions[i].meter);
    IAudioSessionControl_Release(sessions[i].control);
  }
  session_count = 0;
}
/* Every session of every active playback device (an app may play to another
 * device than the default). The session managers are asked afresh each time:
 * an old enumerator does not show new sessions. */
static void read_sessions(IMMDeviceEnumerator *devices, HANDLE snapshot, DWORD parent) {
  IMMDeviceCollection *all = NULL;
  UINT device_count = 0;
  drop_sessions();
  app_count = 0;
  if (FAILED(IMMDeviceEnumerator_EnumAudioEndpoints(devices, eRender, DEVICE_STATE_ACTIVE, &all))) return;
  IMMDeviceCollection_GetCount(all, &device_count);
  for (UINT d = 0; d < device_count; d++) {
    IMMDevice *device = NULL;
    IAudioSessionManager2 *manager = NULL;
    IAudioSessionEnumerator *list = NULL;
    int count = 0;
    if (SUCCEEDED(IMMDeviceCollection_Item(all, d, &device)) &&
        SUCCEEDED(IMMDevice_Activate(device, &SS_IID_IAudioSessionManager2, CLSCTX_ALL, NULL, (void **)&manager)) &&
        SUCCEEDED(IAudioSessionManager2_GetSessionEnumerator(manager, &list))) IAudioSessionEnumerator_GetCount(list, &count);
    for (int i = 0; i < count && session_count < MAX_SESSIONS; i++) {
      IAudioSessionControl *control = NULL;
      IAudioSessionControl2 *details = NULL;
      AudioSessionState state = AudioSessionStateExpired;
      DWORD pid = 0;
      if (FAILED(IAudioSessionEnumerator_GetSession(list, i, &control))) continue;
      IAudioSessionControl_GetState(control, &state);
      /* System sounds have no app; an expired session has no stream left. */
      if (state != AudioSessionStateExpired && SUCCEEDED(IAudioSessionControl_QueryInterface(control, &SS_IID_IAudioSessionControl2, (void **)&details))) {
        if (IAudioSessionControl2_IsSystemSoundsSession(details) == S_OK || FAILED(IAudioSessionControl2_GetProcessId(details, &pid))) pid = 0;
        IAudioSessionControl2_Release(details);
      }
      if (pid && !is_soundstage(pid, parent)) pid = app_of(snapshot, pid);
      int at = 0;
      while (at < app_count && apps[at].pid != pid) at++;
      if (!may_capture(pid, parent) || (at == app_count && app_count == MAX_APPS)) { IAudioSessionControl_Release(control); continue; }
      if (at == app_count) {
        memset(&apps[at], 0, sizeof apps[at]);
        apps[at].pid = pid;
        apps[at].started = started_of(pid);
        names_of(pid, &apps[at]);
        app_count++;
      }
      if (state == AudioSessionStateActive) apps[at].playing = 1;
      Session *session = &sessions[session_count++];
      session->pid = pid;
      session->control = control;
      session->meter = NULL;
      IAudioSessionControl_QueryInterface(control, &SS_IID_IAudioMeterInformation, (void **)&session->meter);
    }
    if (list) IAudioSessionEnumerator_Release(list);
    if (manager) IAudioSessionManager2_Release(manager);
    if (device) IMMDevice_Release(device);
  }
  IMMDeviceCollection_Release(all);
  /* Capturing an app captures what it started: say so for listed ones. */
  for (int i = 0; i < app_count; i++)
    for (int j = 0; j < app_count; j++)
      if (i != j && in_tree_of(snapshot, apps[i].pid, apps[j].pid)) { apps[i].under = apps[j].pid; break; }
}

static int list_apps(DWORD parent, HANDLE parent_process) {
  static char line[MAX_APPS * 600];
  IMMDeviceEnumerator *devices = NULL;
  HMODULE version = LoadLibraryExW(L"version.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (version) {
    version_size = (VersionSizeFn)(void *)GetProcAddress(version, "GetFileVersionInfoSizeW");
    version_info = (VersionInfoFn)(void *)GetProcAddress(version, "GetFileVersionInfoW");
    version_query = version_size && version_info ? (VersionQueryFn)(void *)GetProcAddress(version, "VerQueryValueW") : NULL;
  }
  HRESULT hr = CoCreateInstance(&SS_CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL, &SS_IID_IMMDeviceEnumerator, (void **)&devices);
  if (FAILED(hr)) { status("ERR_INIT", hr, 1); return EXIT_INIT; }
  HANDLE waits[2] = {stop_event, parent_process};
  for (unsigned tick = 0;; tick++) {
    if (tick % 10 == 0) {
      HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
      if (snapshot != INVALID_HANDLE_VALUE) { read_sessions(devices, snapshot, parent); CloseHandle(snapshot); }
      if (app_count != shown_count || memcmp(apps, shown, sizeof(App) * (size_t)app_count)) {
        int length = snprintf(line, sizeof line, "APPS\t%d\n", app_count);
        for (int i = 0; i < app_count; i++)
          length += snprintf(line + length, sizeof line - (size_t)length, "A\t%lu\t%llu\t%lu\t%d\t%s\t%s\n", apps[i].pid, apps[i].started, apps[i].under,
                             apps[i].playing, apps[i].exe, apps[i].name);
        if (!write_all(line, (DWORD)length)) break;
        memcpy(shown, apps, sizeof apps);
        shown_count = app_count;
      }
      if (tick == 0) status("READY", S_OK, 0);
    }
    int length = snprintf(line, sizeof line, "L");
    for (int i = 0; i < app_count; i++) {
      float peak = 0, value = 0;
      for (int j = 0; j < session_count; j++)
        if (sessions[j].pid == apps[i].pid && sessions[j].meter && SUCCEEDED(sessions[j].meter->lpVtbl->GetPeakValue(sessions[j].meter, &value)) && value > peak) peak = value;
      length += snprintf(line + length, sizeof line - (size_t)length, "\t%lu:%d", apps[i].pid, (int)(peak * 1000 + 0.5f));
    }
    length += snprintf(line + length, sizeof line - (size_t)length, "\n");
    if (!write_all(line, (DWORD)length)) break;
    unsigned long long window = (unsigned long long)InterlockedExchange64(&window_asked, 0);
    if (window) {
      App owner;
      memset(&owner, 0, sizeof owner);
      HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
      if (snapshot != INVALID_HANDLE_VALUE) {
        DWORD pid = window_process((HWND)(ULONG_PTR)window);
        if (pid && !is_soundstage(pid, parent)) pid = app_of(snapshot, pid);
        CloseHandle(snapshot);
        if (may_capture(pid, parent)) { owner.pid = pid; owner.started = started_of(pid); names_of(pid, &owner); }
      }
      length = snprintf(line, sizeof line, "W\t%llu\t%lu\t%llu\t%s\t%s\n", window, owner.pid, owner.started, owner.exe, owner.name);
      if (!write_all(line, (DWORD)length)) break;
    }
    if (WaitForMultipleObjects(2, waits, FALSE, 100) != WAIT_TIMEOUT) break;
  }
  drop_sessions();
  IMMDeviceEnumerator_Release(devices);
  return EXIT_OK;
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
  unsigned long long parent = 0, include = 0, started = 0, exclude = 0;
  int list = 0;
  for (int i = 1; i < argc; i++) {
    if (!wcscmp(argv[i], L"--selftest") && argc == 2) return selftest();
    if (!wcscmp(argv[i], L"--list") && !list) { list = 1; continue; }
    if (i + 1 >= argc) return fail("ERR_ARGS", EXIT_ARGS);
    if (!wcscmp(argv[i], L"--parent") && !parent && number(argv[i + 1], 0xFFFFFFFFull, &parent)) i++;
    else if (!wcscmp(argv[i], L"--pid") && !include && number(argv[i + 1], 0xFFFFFFFFull, &include)) i++;
    else if (!wcscmp(argv[i], L"--started") && !started && number(argv[i + 1], 0x7FFFFFFFFFFFFFFFull, &started)) i++;
    else if (!wcscmp(argv[i], L"--exclude-pid") && !exclude && number(argv[i + 1], 0xFFFFFFFFull, &exclude)) i++;
    else return fail("ERR_ARGS", EXIT_ARGS);
  }
  if (!parent || !include != !started || list + !!include + !!exclude != 1) return fail("ERR_ARGS", EXIT_ARGS);

  HANDLE parent_process = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)parent);
  if (!parent_process) return fail("ERR_ARGS", EXIT_ARGS);
  DWORD target = (DWORD)exclude;
  SS_LOOPBACK_MODE mode = SS_LOOPBACK_EXCLUDE_TARGET_PROCESS_TREE;
  HANDLE target_process = NULL;
  if (include) {
    target = (DWORD)include;
    /* Open first, then compare: the open handle keeps the ID from being reused. */
    target_process = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, target);
    if (!target_process || started_of(target) != started || WaitForSingleObject(target_process, 0) == WAIT_OBJECT_0) return fail("ERR_TARGET_GONE", EXIT_GONE);
    if (!may_capture(target, (DWORD)parent)) return fail("ERR_SELF", EXIT_SELF);
    mode = SS_LOOPBACK_INCLUDE_TARGET_PROCESS_TREE;
  }

  ActivateFn activate = activate_function();
  if (!activate && !list) return fail("ERR_OS_TOO_OLD", EXIT_OS);
  stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  HANDLE watcher = CreateThread(NULL, 0, watch_stdin, NULL, 0, NULL);
  if (!stop_event || !watcher) return fail("ERR_INIT", EXIT_INIT);

  HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  if (FAILED(hr)) { status("ERR_INIT", hr, 1); return EXIT_INIT; }
  if (list) return list_apps((DWORD)parent, parent_process);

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
