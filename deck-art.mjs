// Sound Deck pictures: checked and re-made copies in <userData>/soundboard/art/.
// remake({bytes,type}) decodes in the page's worker (ui/deck/art.js).
export function installDeckArt({win,userData,remake}) {
  return {
    // {from:'pick'} | {from:'drop',path}: {value:{ref,animated,shortened,fit}} | {value:null} (cancelled) | {error}
    async add() { return {error:'Unavailable'} },
    // {value:{anim?,still}} as data: URLs.
    async read() { return {error:'Unavailable'} },
    async sweep() {},
  }
}
