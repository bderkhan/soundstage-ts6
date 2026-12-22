// Windows side of the deck window check (deck-focus.cjs), one small console program:
//   deck-game.exe game LOG [top]   a borderless full-screen "game" in its own process. It reads raw
//                             input like a shooter does. A right click turns mouse-look on: the
//                             cursor is hidden, trapped (ClipCursor) and put back to the centre
//                             every few milliseconds for as long as the game is active. A middle
//                             click turns it off.
//   deck-game.exe input       real input and the active window, one command per line on stdin:
//                             move X Y | click N GAP BUTTON | down BUTTON | up BUTTON |
//                             keydown VK | keyup VK | active [1] | where | hit X Y |
//                             raise HWND plain|mouse|attach (coming to the front from here) |
//                             content [0|1] (show window contents while dragging: was, now)
// Build: gcc -O2 -municode -static -s -mwindows -DUNICODE -o deck-game.exe deck-game.c -lgdi32
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

static FILE *out;
static long long now(void) {
  FILETIME f; GetSystemTimePreciseAsFileTime(&f);
  return (long long)((((unsigned long long)f.dwHighDateTime << 32) | f.dwLowDateTime) / 10000ULL - 11644473600000ULL);
}
static void put(const char *kind, long long v) { fprintf(out, "{\"t\":%lld,\"k\":\"%s\",\"v\":%lld}\n", now(), kind, v); fflush(out); }
static void look(BOOL on) { fprintf(out, "{\"t\":%lld,\"k\":\"look\",\"v\":%s}\n", now(), on ? "true" : "false"); fflush(out); }

static BOOL looking, active, hidden;
static void hold(HWND w) {
  BOOL want = looking && active;
  if (want != hidden) { ShowCursor(!want); hidden = want; if (!want) { ClipCursor(NULL); if (GetCapture() == w) ReleaseCapture(); } else SetCapture(w); }
  if (!want) return;
  RECT r; GetClientRect(w, &r);
  POINT c = {(r.right - r.left) / 2, (r.bottom - r.top) / 2}; ClientToScreen(w, &c);
  RECT box = {c.x - 50, c.y - 50, c.x + 50, c.y + 50};
  ClipCursor(&box); SetCursorPos(c.x, c.y);
}
// F6: hotkeys of other programs don't work while this game is in front, as some games ask for.
// F7: they do again.
static void keyboard(HWND w, BOOL deaf) {
  RAWINPUTDEVICE d = {1, 6, deaf ? 0x00000200 /* RIDEV_NOHOTKEYS */ : 0, w};
  put(deaf ? "deaf" : "hears", RegisterRawInputDevices(&d, 1, sizeof d));
}
static LRESULT CALLBACK proc(HWND w, UINT m, WPARAM a, LPARAM b) {
  switch (m) {
    case WM_ACTIVATE: active = LOWORD(a) != WA_INACTIVE; put(active ? "focus" : "blur", 0); hold(w); return 0;
    case WM_SIZE: if (a == SIZE_MINIMIZED) put("minimize", 0); return 0;
    case WM_TIMER: hold(w); return 0;
    case WM_SYSKEYDOWN: case WM_KEYDOWN:
      if (a == VK_F6 || a == VK_F7) keyboard(w, a == VK_F6); else put("keydown", (long long)a);
      return 0;
    case WM_SYSKEYUP: case WM_KEYUP: put("keyup", (long long)a); return 0;
    case WM_LBUTTONDOWN: {
      POINT p = {(short)LOWORD(b), (short)HIWORD(b)}; HWND under = WindowFromPoint(p); wchar_t title[64] = L"";
      GetWindowText(under, title, 64);
      fprintf(out, "{\"t\":%lld,\"k\":\"mousedown\",\"v\":0,\"at\":[%ld,%ld],\"under\":\"%ls\"}\n", now(), p.x, p.y, title); fflush(out);
      return 0;
    }
    case WM_LBUTTONUP: put("mouseup", 0); return 0;
    case WM_RBUTTONDOWN: put("mousedown", 2); looking = TRUE; hold(w); look(TRUE); return 0;
    case WM_RBUTTONUP: put("mouseup", 2); return 0;
    case WM_MBUTTONDOWN: looking = FALSE; hold(w); look(FALSE); return 0;
    case WM_INPUT: {
      RAWINPUT raw; UINT size = sizeof raw;
      if (GetRawInputData((HRAWINPUT)b, RID_INPUT, &raw, &size, sizeof(RAWINPUTHEADER)) != (UINT)-1) {
        if (raw.header.dwType == RIM_TYPEMOUSE && (raw.data.mouse.usButtonFlags & RI_MOUSE_LEFT_BUTTON_DOWN)) put("rawclick", 0);
        if (raw.header.dwType == RIM_TYPEKEYBOARD && !(raw.data.keyboard.Flags & RI_KEY_BREAK)) put("rawkey", raw.data.keyboard.VKey);
      }
      return DefWindowProc(w, m, a, b);
    }
    case WM_ERASEBKGND: { RECT r; GetClientRect(w, &r); HBRUSH h = CreateSolidBrush(RGB(32, 48, 64)); FillRect((HDC)a, &r, h); DeleteObject(h); return 1; }
    case WM_DESTROY: PostQuitMessage(0); return 0;
  }
  return DefWindowProc(w, m, a, b);
}
static int game(const wchar_t *path, BOOL top) {
  if (!(out = _wfopen(path, L"a"))) return 2;
  WNDCLASS c = {0};
  c.lpfnWndProc = proc; c.hInstance = GetModuleHandle(NULL); c.lpszClassName = L"DeckGame"; c.hCursor = LoadCursor(NULL, IDC_CROSS);
  RegisterClass(&c);
  int wide = GetSystemMetrics(SM_CXSCREEN), tall = GetSystemMetrics(SM_CYSCREEN);
  HWND w = CreateWindowEx(top ? WS_EX_TOPMOST : 0, L"DeckGame", L"FAKEGAME", WS_POPUP | WS_VISIBLE, 0, 0, wide, tall, NULL, NULL, c.hInstance, NULL);
  if (!w) return 3;
  RAWINPUTDEVICE d = {1, 2, 0, w};
  RegisterRawInputDevices(&d, 1, sizeof d); keyboard(w, FALSE);
  SetForegroundWindow(w);
  SetTimer(w, 1, 8, NULL);
  put("ready", 0);
  MSG m;
  while (GetMessage(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessage(&m); }
  return 0;
}

static void mouse(DWORD flags, long x, long y) {
  INPUT i = {0}; i.type = INPUT_MOUSE; i.mi.dwFlags = flags; i.mi.dx = x; i.mi.dy = y;
  SendInput(1, &i, sizeof i);
}
static void button(int b, BOOL down) { mouse(b == 2 ? (down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP) : b == 3 ? (down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP) : (down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP), 0, 0); }
static void key(int vk, BOOL down) {
  INPUT i = {0}; i.type = INPUT_KEYBOARD; i.ki.wVk = (WORD)vk; i.ki.wScan = (WORD)MapVirtualKey((UINT)vk, MAPVK_VK_TO_VSC); i.ki.dwFlags = down ? 0 : KEYEVENTF_KEYUP;
  SendInput(1, &i, sizeof i);
}
// Who is in front, where the pointer is and what is under it, and whether it is trapped.
static void where(void) {
  POINT p = {0}; RECT c = {0}; wchar_t a[64] = L"", b[64] = L"", k[64] = L"";
  GetCursorPos(&p); GetClipCursor(&c);
  HWND front = GetForegroundWindow(), under = WindowFromPoint(p), root = under ? GetAncestor(under, GA_ROOT) : NULL;
  if (front) GetWindowText(front, a, 64);
  if (root) { GetWindowText(root, b, 64); GetClassName(under, k, 64); }
  printf("front=%ls pointer=%ld,%ld over=%ls (%ls) %s\n", front ? a : L"(none)", p.x, p.y, b, k,
    c.right - c.left < GetSystemMetrics(SM_CXVIRTUALSCREEN) ? "trapped" : "free");
}
static void hit(int x, int y) {
  POINT p = {x, y}; wchar_t t[64] = L""; HWND w = WindowFromPoint(p), root = w ? GetAncestor(w, GA_ROOT) : NULL; DWORD_PTR code = 0;
  if (root) { GetWindowText(root, t, 64); SendMessageTimeout(w, WM_NCHITTEST, 0, MAKELPARAM(x, y), SMTO_ABORTIFHUNG, 500, &code); }
  printf("%ls:%d\n", t, (int)code);
}
static void raise_window(HWND w, const char *how) {
  DWORD me = GetCurrentThreadId(), other = GetWindowThreadProcessId(GetForegroundWindow(), NULL);
  if (!strcmp(how, "mouse")) { INPUT i = {0}; i.type = INPUT_MOUSE; SendInput(1, &i, sizeof i); }
  BOOL joined = !strcmp(how, "attach") && AttachThreadInput(me, other, TRUE);
  BOOL done = SetForegroundWindow(w);
  if (joined) AttachThreadInput(me, other, FALSE);
  printf("SetForegroundWindow=%d%s\n", done, joined ? " attached" : "");
}
static int input(void) {
  char line[256];
  while (fgets(line, sizeof line, stdin)) {
    char word[32] = ""; int a = 0, b = 0, c = 1;
    sscanf(line, "%31s %d %d %d", word, &a, &b, &c);
    if (!strcmp(word, "move")) {
      long left = GetSystemMetrics(SM_XVIRTUALSCREEN), top = GetSystemMetrics(SM_YVIRTUALSCREEN);
      long wide = GetSystemMetrics(SM_CXVIRTUALSCREEN), tall = GetSystemMetrics(SM_CYVIRTUALSCREEN);
      // Wine now and then puts the pointer back where it was: check, and send again.
      for (int i = 0; i < 5; i++) {
        POINT p;
        mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ((a - left) * 65536 + 32768) / wide, ((b - top) * 65536 + 32768) / tall);
        Sleep(15);
        if (GetCursorPos(&p) && labs(p.x - a) <= 2 && labs(p.y - b) <= 2) break;
      }
    } else if (!strcmp(word, "click")) {
      for (int i = 0; i < a; i++) { if (i) Sleep((DWORD)b); button(c, TRUE); Sleep(12); button(c, FALSE); }
    } else if (!strcmp(word, "down")) button(a, TRUE);
    else if (!strcmp(word, "up")) button(a, FALSE);
    else if (!strcmp(word, "keydown")) key(a, TRUE);
    else if (!strcmp(word, "keyup")) key(a, FALSE);
    else if (!strcmp(word, "active")) {
      wchar_t title[128] = L""; char text[384] = "";
      HWND w = GetForegroundWindow();
      if (w) { GetWindowText(w, title, 128); WideCharToMultiByte(CP_UTF8, 0, title, -1, text, sizeof text, NULL, NULL); }
      if (a == 1 && w) { wchar_t name[64] = L""; GetClassName(w, name, 64); DWORD id = 0; GetWindowThreadProcessId(w, &id); printf("%s class=%ls pid=%lu visible=%d\n", text, name, id, IsWindowVisible(w)); }
      else printf("%s\n", w ? text : "(none)");
      fflush(stdout);
      continue;
    }
    else if (!strcmp(word, "where")) { where(); fflush(stdout); continue; }
    else if (!strcmp(word, "hit")) { hit(a, b); fflush(stdout); continue; }
    else if (!strcmp(word, "raise")) {
      long long id = 0; char how[16] = "plain";
      sscanf(line, "%*s %lld %15s", &id, how); raise_window((HWND)(INT_PTR)id, how); fflush(stdout); continue;
    }
    else if (!strcmp(word, "content")) {
      BOOL was = FALSE, is = FALSE; int want = -1;
      SystemParametersInfo(SPI_GETDRAGFULLWINDOWS, 0, &was, 0);
      if (sscanf(line, "%*s %d", &want) == 1) SystemParametersInfo(SPI_SETDRAGFULLWINDOWS, (UINT)want, NULL, 0);
      SystemParametersInfo(SPI_GETDRAGFULLWINDOWS, 0, &is, 0);
      printf("%d %d\n", was, is); fflush(stdout); continue;
    }
    printf("ok\n"); fflush(stdout);
  }
  return 0;
}
int wmain(int n, wchar_t **v) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (n >= 3 && !wcscmp(v[1], L"game")) return game(v[2], n == 4);
  if (n == 2 && !wcscmp(v[1], L"input")) return input();
  return 1;
}
