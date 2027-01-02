'use client';

import { useEffect, useState } from 'react';

/**
 * Height the on-screen keyboard takes from the bottom of the layout viewport,
 * so a panel can sit right on top of it. null when no keyboard is shown; 0
 * when the page is scrolled so far that the keyboard covers nothing of it.
 */
export const useKeyboardInset = () => {
  const [inset, setInset] = useState<number | null>(null);
  useEffect(() => {
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!viewport) {
      return;
    }
    const update = () => {
      // Zooming in makes the viewport smaller too, in step with the scale.
      const missing = window.innerHeight - viewport.height * (viewport.scale || 1);
      // Small differences are browser chrome, not a keyboard.
      setInset(
        missing > 80
          ? Math.max(
              window.innerHeight - viewport.height - viewport.offsetTop,
              0
            )
          : null
      );
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
};
