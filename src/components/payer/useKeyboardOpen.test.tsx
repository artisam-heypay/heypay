import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardOpen } from "./useKeyboardOpen";

const view = Object.assign(new EventTarget(), { height: 800, scale: 1 });

function resize(height: number, scale = 1) {
  act(() => {
    Object.assign(view, { height, scale });
    view.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => {
  Object.assign(view, { height: 800, scale: 1 });
  vi.stubGlobal("visualViewport", view);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useKeyboardOpen", () => {
  it("is on while a keyboard covers the page, and off once it is gone", () => {
    const { result } = renderHook(() => useKeyboardOpen());
    expect(result.current).toBe(false);
    resize(500);
    expect(result.current).toBe(true);
    resize(800);
    expect(result.current).toBe(false);
  });

  it("takes neither the browser's own bars nor zooming in for a keyboard", () => {
    const { result } = renderHook(() => useKeyboardOpen());
    resize(720);
    expect(result.current).toBe(false);
    resize(400, 2);
    expect(result.current).toBe(false);
  });
});
