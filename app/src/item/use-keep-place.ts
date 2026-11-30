import { useEffect, useLayoutEffect, useRef } from "react";
import { anchorTop } from "../chat/transcript-window";
import { awayFromEnd } from "./thread-follow";

export interface Reading {
  row: Element;
  offset: number;
  scrollTop: number;
}

function readingAt(el: HTMLElement): Reading | null {
  const top = el.getBoundingClientRect().top;
  const rows = el.querySelectorAll("[data-row]:not([data-row] [data-row])");
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].getBoundingClientRect().bottom > top + 1) hi = mid;
    else lo = mid + 1;
  }
  if (lo >= rows.length) return null;
  const row = rows[lo];
  return { row, offset: row.getBoundingClientRect().top - top, scrollTop: el.scrollTop };
}

export function keepReading(el: HTMLElement, was: Reading | null): Reading | null {
  const elTop = el.getBoundingClientRect().top;
  if (was?.row.isConnected) {
    const rect = was.row.getBoundingClientRect();
    const expected = was.offset - (el.scrollTop - was.scrollTop);
    const moved = rect.top - elTop - expected;
    const shift = Math.abs(moved) >= 1 ? moved : 0;
    if (shift) el.scrollTop += shift;
    const top = rect.top - shift;
    const bottom = rect.bottom - shift;
    if (top <= elTop + 1 && bottom > elTop + 1) return { row: was.row, offset: top - elTop, scrollTop: el.scrollTop };
  }
  return readingAt(el);
}

export function putBackAfterReveal(el: HTMLElement, was: { top: number; height: number }): Reading | null {
  const top = anchorTop(was.top, was.height, el.scrollHeight);
  if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  return keepReading(el, null);
}

export interface Before {
  top: number;
  height: number;
}

export function holdPlace(el: HTMLElement, reading: Reading | null, moving = false): Reading | null {
  return awayFromEnd(el) ? keepReading(el, moving ? null : reading) : null;
}

export function placeAfterReveal(el: HTMLElement, before: Before | null, reading: Reading | null): Reading | null {
  if (!awayFromEnd(el)) return null;
  if (!before) return keepReading(el, null);
  if (reading?.row.isConnected) return keepReading(el, reading);
  return putBackAfterReveal(el, before);
}

/**
 * Keeps your place in the desktop thread while you read above the bottom. The app's WebKit window has no scroll
 * anchoring of its own, and MessageScroller holds a place only when its first row moves down, which a day marker or a
 * turn drawn again never does: so the rows a reveal mounts above, and a picture loading or a step opening above, would
 * push what you read out of view. `start` is the window's first row; `beforeReveal` is called just before it moves up.
 * While the thread moves (`moving`), the place is only noted: WebKit's scrolling thread owns the offset during a gesture,
 * and an offset written then is lost or lands late, which moves the reader a screen away.
 * The rows it keeps in place are the entries' own `data-row` elements (a message, a stretch of work, an event, a widget).
 */
export function useKeepPlace(start: number, moving: () => boolean) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reading = useRef<Reading | null>(null);
  const before = useRef<Before | null>(null);
  const frameRef = useRef(0);
  const onScroll = (el: HTMLElement) => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      reading.current = holdPlace(el, reading.current, true);
    });
  };
  const beforeReveal = (el: HTMLElement) => {
    if (frameRef.current) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      reading.current = holdPlace(el, reading.current, true);
    }
    const prev = before.current;
    if (!prev) before.current = { top: el.scrollTop, height: el.scrollHeight };
  };
  useLayoutEffect(() => {
    const el = viewportRef.current;
    const was = before.current;
    before.current = null;
    if (el) reading.current = placeAfterReveal(el, was, reading.current);
  }, [start]);
  useEffect(() => {
    const el = viewportRef.current;
    const box = contentRef.current;
    if (!el || !box) return;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight > 0) reading.current = holdPlace(el, reading.current, moving());
    });
    ro.observe(box);
    return () => {
      ro.disconnect();
      if (frameRef.current) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
    };
  }, [moving]);
  return { viewportRef, contentRef, onScroll, beforeReveal };
}
