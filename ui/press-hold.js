// Lists that are rebuilt on every server update lose a click when the row is
// replaced between press and release: the browser then sends no click at all.
// While the primary button, a finger or Space is down inside one of `areas`,
// a redraw waits and runs once, right after the click has been delivered.
//   const press=createPressHold(areas, redraw)
//   function draw(){ if(press.hold()) return; ... }
//   press.end()   a drag has started: no click will follow, draw again now
//   press.clear() the lists are going away: forget the waiting redraw
export function createPressHold(areas,redraw){
  let held=null, waiting=false, timer
  const inside=e=>areas.some(area=>area.contains(e.target))
  function end(){
    clearTimeout(timer); held=null
    if(!waiting) return
    waiting=false
    redraw()
  }
  function begin(by){ clearTimeout(timer); held=by }
  // The click follows the release in the same task for a mouse or a key; a
  // tap may send it a little later.
  function release(e){
    if(held===null || held!==(e.type==='keyup' ? e.code : e.pointerId)) return
    clearTimeout(timer)
    timer=setTimeout(end,e.pointerType==='touch' ? 80 : 0)
  }
  addEventListener('pointerdown',e=>{ if(e.button===0 && e.isPrimary && inside(e)) begin(e.pointerId) },true)
  addEventListener('pointerup',release,true)
  addEventListener('keydown',e=>{ if(e.code==='Space' && !e.repeat && inside(e)) begin(e.code) },true)
  addEventListener('keyup',release,true)
  addEventListener('pointercancel',end,true)
  addEventListener('blur',end)
  return {
    // True while a press is down: the caller skips this redraw.
    hold(){ if(held!==null) waiting=true; return held!==null },
    end,
    clear(){ clearTimeout(timer); held=null; waiting=false },
  }
}
