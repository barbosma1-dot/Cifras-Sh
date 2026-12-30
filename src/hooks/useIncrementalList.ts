import { useCallback, useEffect, useRef, useState } from 'react';

const STEP = 60;

/** Desenha a lista aos poucos: 60 itens e mais 60 quando o fim se aproxima. */
export function useIncrementalList(resetKey: string) {
  const [count, setCount] = useState(STEP);
  const observer = useRef<IntersectionObserver | null>(null);

  useEffect(() => setCount(STEP), [resetKey]);
  useEffect(() => () => observer.current?.disconnect(), []);

  const sentinelRef = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) setCount(c => c + STEP);
    }, { rootMargin: '600px' });
    observer.current.observe(node);
  }, [count]); // recria após cada lote para continuar se o fim ainda estiver visível

  return { count, sentinelRef };
}
