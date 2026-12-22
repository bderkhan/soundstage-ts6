// The deck window: the pop-up over a game, or the pop-out on another screen.
export function installDeckWindow({win,userData,deck,isLive,onChange}) {
  return {
    // 'popup' | 'popout' | 'closed' | 'toggle' | 'pin' | 'grid' | 'busy'; giveBack:false when the app comes forward.
    async to() { return {error:'Unavailable'} },
    // The opening key went down or up.
    key() {},
    // A sound square was pressed in the window: false while the pop-up is closing.
    pressing() { return true },
    // The sound started: the pop-up closes unless it is pinned.
    played() {},
    state() { return {mode:'closed',pinned:false} },
    send() {},
    trusted() { return false },
    // Connection, opening key or grid changed.
    sync() {},
    close() {},
  }
}
