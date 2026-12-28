import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import "./styles/RibbonNavigation.css";

type Props = { tab: string; zh: boolean; focus: boolean };
type Lane = "commands" | "shortcuts";

// Start the next page at the first clipped control. A fixed stride can split
// a wide channel selector between every reachable pair of pages.
function page(strip: HTMLElement, direction: -1 | 1) {
  const bounds = strip.getBoundingClientRect();
  const left = bounds.left + strip.clientLeft;
  const right = left + strip.clientWidth;
  let step = Math.max(24, strip.clientWidth - 8);
  for (const control of strip.querySelectorAll("button, input, select, [tabindex]")) {
    const box = control.getBoundingClientRect();
    const edge = direction > 0 ? right : left;
    if (box.left >= edge || box.right <= edge) continue;
    const distance = direction > 0 ? box.left - left : right - box.right;
    if (distance > 5) step = Math.min(step, distance - 4);
  }
  strip.scrollBy({ left: direction * step, behavior: "instant" });
}

// Keep the original buttons in one place. Measure both strips independently:
// they have different widths and may change without a window resize.
export function RibbonNavigation({ lane, tab, zh, focus }: Props & { lane: Lane }) {
  const first = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLElement | null>(null);
  const [edges, setEdges] = useState(0);
  const ribbon = lane === "commands";
  useLayoutEffect(() => {
    const el = first.current!.parentElement!.querySelector<HTMLElement>(ribbon ? ".workbench-ribbon" : ".ff-tools")!;
    strip.current = el;
    el.scrollLeft = 0;
    function measure() {
      const end = el.scrollWidth - el.clientWidth;
      setEdges(el.clientWidth && end > 1 ? Number(el.scrollLeft > 1) + 2 * Number(el.scrollLeft < end - 1) : 0);
    }
    function reveal(event: FocusEvent) {
      // Native Tab navigation may leave most of a partially visible button
      // outside the strip. Only move this lane, never the plot or the page.
      if (!(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible")) return;
      const rect = event.target.getBoundingClientRect();
      const left = el.getBoundingClientRect().left + el.clientLeft;
      const right = left + el.clientWidth;
      if (rect.left < left) el.scrollLeft += Math.floor(rect.left - left) - 4;
      else if (rect.right > right) el.scrollLeft += Math.ceil(rect.right - right) + 4;
    }
    const resize = new ResizeObserver(measure);
    function watch() {
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
      measure();
    }
    const children = new MutationObserver(watch);
    children.observe(el, { childList: true });
    el.addEventListener("scroll", measure);
    el.addEventListener("focusin", reveal);
    watch();
    return () => {
      resize.disconnect();
      children.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("focusin", reveal);
    };
  }, [ribbon, tab, focus, zh]);
  const name = ribbon ? (zh ? "命令" : "commands") : (zh ? "快捷工具" : "shortcuts");
  return <>{([-1,1] as const).map(direction => {
    const left = direction === -1;
    const label = zh ? (left ? "前面的" : "后面的") + name : (left ? "Previous " : "More ") + name;
    return <button key={direction} ref={left ? first : undefined} type="button"
      className="ribbon-step" data-lane={lane} data-side={left ? "left" : "right"}
      hidden={!edges} disabled={!(edges & (left ? 1 : 2))}
      title={label} aria-label={label}
      onClick={() => page(strip.current!, direction)}>
      {left ? <ChevronLeft size={14}/> : <ChevronRight size={14}/>}
    </button>;
  })}</>;
}

// The plot controls scroll independently. Keep errors below their own input
// and hide the message if the field has scrolled completely out of view.
export function RibbonWarning({ message }: { message: string }) {
  const pin = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const field = pin.current!.parentElement!;
    const nav = field.closest("nav") ?? field;
    const label = tip.current!;
    function position() {
      const box = field.getBoundingClientRect(), viewport = nav.getBoundingClientRect();
      const right = Math.min(box.right, viewport.right, window.innerWidth - 4);
      label.hidden = !field.offsetWidth || right <= Math.max(box.left, viewport.left);
      label.style.left = Math.max(4, right - label.offsetWidth) + "px";
      label.style.top = Math.min(window.innerHeight - label.offsetHeight, box.bottom + 3) + "px";
    }
    const observer = new ResizeObserver(position);
    observer.observe(field);
    observer.observe(nav);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    position();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [message]);
  return <><span hidden ref={pin}/>{createPortal(
    <span ref={tip} role="alert" className="pr-warning ribbon-warning">{message}</span>,document.body
  )}</>;
}
