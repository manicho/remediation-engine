export function a(el: HTMLElement, name: string) {
  // ruleid: re.xss.dom-sink
  el.innerHTML = `<b>${name}</b>`;
}
export function b(el: HTMLElement) {
  // ok: re.xss.dom-sink
  el.innerHTML = '';
}
