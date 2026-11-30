"use client";

import * as React from "react";

/** Hauteur de la barre collante qui remplace l'en-tête d'une fiche au scroll. */
export const COMPACT_BAR_HEIGHT = 44;

/**
 * En-tête de fiche qui scrolle avec le contenu, remplacé par une barre collante
 * de 44 px dès qu'il passe sous elle (marge haute de -44 px). À brancher :
 * `scrollRef` sur le conteneur qui scrolle, `headerRef` sur l'en-tête.
 * `resetKey` (l'id du deal) remet la fiche en haut à chaque changement.
 */
export function useCompactHeader(resetKey: string | null, ready: boolean) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const headerRef = React.useRef<HTMLDivElement | null>(null);
  const [compact, setCompact] = React.useState(false);

  React.useEffect(() => {
    setCompact(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [resetKey]);

  React.useEffect(() => {
    const root = scrollRef.current;
    const target = headerRef.current;
    if (!ready || !root || !target || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(([entry]) => setCompact(!entry.isIntersecting), {
      root,
      rootMargin: `-${COMPACT_BAR_HEIGHT}px 0px 0px 0px`,
      threshold: 0,
    });
    obs.observe(target);
    return () => obs.disconnect();
  }, [resetKey, ready]);

  return { scrollRef, headerRef, compact };
}

/** Style de la barre collante (en surimpression, pour ne pas faire sauter le contenu). */
export const COMPACT_BAR_STYLE: React.CSSProperties = {
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  zIndex: 5,
  height: COMPACT_BAR_HEIGHT,
  boxSizing: "border-box",
  padding: "0 20px",
  display: "flex",
  alignItems: "center",
  gap: 10,
  background: "rgba(255,255,255,0.97)",
  borderBottom: "1px solid #eeeeee",
  boxShadow: "0 4px 14px rgba(17,17,17,0.06)",
};
