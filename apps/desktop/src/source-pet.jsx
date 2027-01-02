import React, { useEffect, useRef, useState } from "react";
import animationData from "../public/reference/clawd-laptop.json";
import { clawdClassName, clawdReplayButtonClassName } from "./generated/code-start/pet.mjs";
import { useReducedMotion } from "./use-reduced-motion.js";
import "./source-composer.css";

let playerPromise;
const loadPlayer = () => playerPromise ??= import("../public/reference/lottie-player.js").then((module) => module.default);

// Original ClawdLaptopInner: exact animation data, player, 80px geometry and replay. The button is its replayOnClick
// branch with the original classes (generated/code-start/pet.mjs): k7's O7 position (right-[-13px],
// bottom-[calc(var(--cds-ring-outer,0px)-144px/11)], 80px, mirrored) and the inner button's own classes, where only the
// sprite's painted paths take a click. The slot is k7's wrapper (relative, height 0, no pointer events) at its layer
// z-index 2 (rd(2) over the root layer). The lottie player, reduced motion and the replay token stay the host's.
export function SourcePet({ replayToken, listeningLoop = false, className = "" }) {
  const container = useRef(null);
  const animation = useRef(null);
  const previousToken = useRef(replayToken);
  const [ready, setReady] = useState(false);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    let canceled = false;
    let instance;
    let onReady;
    setReady(false);
    loadPlayer().then((player) => {
      if (canceled || !container.current) return;
      instance = player.loadAnimation({
        container: container.current,
        renderer: "svg",
        // Single loop control: Lottie's own loop flag, kept in sync with `listeningLoop` below.
        loop: listeningLoop && !reduceMotion,
        autoplay: !reduceMotion && !document.hidden,
        animationData: structuredClone(animationData),
      });
      animation.current = instance;
      onReady = () => {
        if (canceled) return;
        if (reduceMotion) instance.goToAndStop(Math.max(instance.totalFrames - 1, 0), true);
        else if (document.hidden) instance.pause();
        setReady(true);
      };
      instance.addEventListener("DOMLoaded", onReady);
      if (instance.isLoaded) onReady();
    }).catch(() => { /* Keep the decorative slot empty if the asset cannot load. */ });
    return () => {
      canceled = true;
      if (instance) {
        if (onReady) instance.removeEventListener("DOMLoaded", onReady);
        instance.destroy();
      }
      if (animation.current === instance) animation.current = null;
    };
  }, [reduceMotion]);

  useEffect(() => {
    const instance = animation.current;
    if (!instance) return;
    instance.loop = listeningLoop && !reduceMotion;
    if (instance.loop && instance.isPaused && !document.hidden) instance.goToAndPlay(0, true);
  }, [listeningLoop, reduceMotion, ready]);

  useEffect(() => {
    const syncVisibility = () => {
      const instance = animation.current;
      if (!instance || reduceMotion) return;
      if (document.hidden) {
        instance.pause();
        return;
      }
      if (!instance.isPaused) return;
      const total = instance.totalFrames ?? 0;
      const atEnd = total > 0 && instance.currentFrame >= total - 1;
      if (atEnd && !listeningLoop) return;
      if (atEnd) instance.goToAndPlay(0, true);
      else instance.play();
    };
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, [listeningLoop, reduceMotion, ready]);

  useEffect(() => {
    if (previousToken.current === replayToken) return;
    previousToken.current = replayToken;
    if (!reduceMotion) animation.current?.goToAndPlay(0, true);
  }, [replayToken, reduceMotion]);

  return (
    <div className={`sc-pet-slot ${className}`} aria-hidden="true" style={{ zIndex: 2 }}>
      <button type="button" tabIndex={-1} aria-hidden="true" data-clawd="" className={`${clawdClassName} ${clawdReplayButtonClassName}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { if (!reduceMotion) animation.current?.goToAndPlay(0, true); }}>
        <span className="sc-pet-animation w-full h-full" ref={container} data-ready={ready || undefined} />
      </button>
    </div>
  );
}
