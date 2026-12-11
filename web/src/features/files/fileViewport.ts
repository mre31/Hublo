import { useLayoutEffect, useRef, useState } from 'react';

// Match the grid tracks and breakpoint used by short folders.
const GRID_MIN = 124;
const OVERSCAN = 3;

export function useFileViewport(
  containerRef: React.RefObject<HTMLDivElement | null>,
  count: number,
  grid: boolean,
) {
  const listingRef = useRef<HTMLDivElement>(null);
  const virtual = count > 48;
  const [layout, setLayout] = useState({ columns: 1, rowHeight: 144, gapX: 0, gapY: 0, first: 0, last: 0 });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const listing = listingRef.current;
    if (!virtual || !container || !listing) return;
    const breakpoint = window.matchMedia('(min-width: 40rem)');
    const root = document.documentElement;
    const update = () => {
      const rem = parseFloat(getComputedStyle(root).fontSize);
      const gapX = grid ? rem : 0;
      const gapY = grid ? 1.5 * rem : 0;
      const width = parseFloat(getComputedStyle(listing).width);
      const columns = !grid ? 1 : !breakpoint.matches ? 2 :
        Math.max(1, Math.floor((width + gapX) / (GRID_MIN + gapX)));
      const rowHeight = grid ? 9.5 * rem : Math.max(27 + 1.25 * rem, 3.25 * rem);
      const stride = rowHeight + gapY;
      const visibleTop = container.getBoundingClientRect().top - listing.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(visibleTop / stride) - OVERSCAN) * columns;
      const last = Math.min(count, (Math.ceil((visibleTop + container.clientHeight) / stride) + OVERSCAN) * columns);
      setLayout((previous) =>
        previous.columns === columns && previous.rowHeight === rowHeight && previous.gapX === gapX &&
        previous.gapY === gapY && previous.first === first && previous.last === last
          ? previous
          : { columns, rowHeight, gapX, gapY, first, last },
      );
    };
    const resize = new ResizeObserver(update);
    resize.observe(container);
    resize.observe(listing);
    const fontScale = new MutationObserver(update);
    fontScale.observe(root, { attributes: true, attributeFilter: ['style'] });
    breakpoint.addEventListener('change', update);
    container.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      resize.disconnect();
      fontScale.disconnect();
      breakpoint.removeEventListener('change', update);
      container.removeEventListener('scroll', update);
    };
  }, [containerRef, count, grid, virtual]);

  return { listingRef, virtual, ...layout };
}
