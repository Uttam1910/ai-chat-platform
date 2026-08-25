import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Auto-scroll that yields to the reader.
 *
 * The rule: follow new content only while the viewport is already at the
 * bottom. The moment someone scrolls up — to re-read an earlier paragraph while
 * the answer is still arriving — following stops, and a button appears to
 * return. Yanking the viewport back is the single most irritating thing a chat
 * UI can do.
 */

const BOTTOM_THRESHOLD_PX = 80;

export function useAutoScroll<T extends HTMLElement>(dependencies: unknown[]) {
  const containerRef = useRef<T>(null);
  const [pinned, setPinned] = useState(true);
  const [showJump, setShowJump] = useState(false);

  const isAtBottom = useCallback((element: HTMLElement) => {
    return element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD_PX;
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const element = containerRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior });
    setPinned(true);
    setShowJump(false);
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const onScroll = () => {
      const atBottom = isAtBottom(element);
      setPinned(atBottom);
      // Only offer the jump button when there is somewhere to jump to.
      setShowJump(!atBottom && element.scrollHeight > element.clientHeight + BOTTOM_THRESHOLD_PX);
    };

    element.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => element.removeEventListener('scroll', onScroll);
  }, [isAtBottom]);

  // Follow content growth, but only while pinned.
  useEffect(() => {
    if (!pinned) return;
    const element = containerRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, dependencies);

  return { containerRef, pinned, showJump, scrollToBottom };
}
