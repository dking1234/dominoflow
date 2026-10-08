// React wrapper around DominoStage. Loaded lazily, so three.js and the physics engine
// are only downloaded the first time someone completes a task.
import { useEffect, useRef } from 'react';
import { DominoStage } from './DominoStage.js';
import { burstLayout, finaleLayout } from './layouts.js';

export default function DominoCanvas({ mode, fell, unlocked, onProgress, onDone, onFail, stageRef, className }) {
  const canvas = useRef(null);
  const handlers = useRef({ onProgress, onDone, onFail });
  handlers.current = { onProgress, onDone, onFail };

  useEffect(() => {
    let stage;
    try {
      const layout = mode === 'finale' ? finaleLayout() : burstLayout({ fell, unlocked });
      stage = new DominoStage(canvas.current, {
        layout,
        mode,
        // The burst plays in gentle slow motion so a short chain still reads as a chain reaction.
        speed: mode === 'finale' ? 1 : 0.6,
        preroll: mode === 'finale' ? 1.1 : 0.3,
        onProgress: (f, n) => handlers.current.onProgress?.(f, n),
        onDone: () => handlers.current.onDone?.(),
      });
      if (stageRef) stageRef.current = stage;
      stage.start().catch((err) => handlers.current.onFail?.(err));
    } catch (err) {
      handlers.current.onFail?.(err);
    }
    return () => {
      stage?.dispose();
      if (stageRef) stageRef.current = null;
    };
  }, [mode, fell, unlocked, stageRef]);

  return <canvas ref={canvas} className={className} aria-hidden="true" />;
}
