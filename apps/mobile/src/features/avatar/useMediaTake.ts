import { useCallback, useEffect, useRef, useState } from 'react';

export interface MediaTakeOptions {
  /** The live stream to record, read when recording starts. */
  getStream: () => MediaStream | null;
  mime: string | null;
  /** Stop is refused before this many seconds, and the recording stops itself at `max`. */
  min: number;
  max: number;
  videoBitsPerSecond?: number;
}

/**
 * Records a MediaStream with a minimum and a maximum length. `take` is the finished recording. If the recording ends
 * on its own before it was stopped (the app went to the background, the camera was taken away) `interrupted` is
 * set and nothing is kept.
 */
export function useMediaTake({ getStream, mime, min, max, videoBitsPerSecond }: MediaTakeOptions) {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [take, setTake] = useState<Blob | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const finishing = useRef(false);
  const startedAt = useRef(0);

  const finish = useCallback(() => {
    if (!rec.current) return;
    finishing.current = true;
    rec.current.stop();
  }, []);

  const start = useCallback((): boolean => {
    const stream = getStream();
    if (!stream || !mime || typeof MediaRecorder === 'undefined') return false;
    chunks.current = [];
    finishing.current = false;
    setInterrupted(false);
    setTake(null);
    const r = new MediaRecorder(stream, { mimeType: mime, ...(videoBitsPerSecond ? { videoBitsPerSecond } : {}) });
    r.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.current.push(e.data);
    };
    r.onstop = () => {
      rec.current = null;
      setRecording(false);
      if (!finishing.current) {
        setInterrupted(true);
        setElapsed(0);
        return;
      }
      setTake(new Blob(chunks.current, { type: mime }));
    };
    r.start(1000);
    rec.current = r;
    startedAt.current = Date.now();
    setElapsed(0);
    setRecording(true);
    return true;
  }, [getStream, mime, videoBitsPerSecond]);

  /** The parent's Stop button: ignored until `min` seconds have passed. */
  const stop = useCallback(() => {
    if (Math.floor((Date.now() - startedAt.current) / 1000) < min) return;
    finish();
  }, [finish, min]);

  const clear = useCallback(() => {
    setTake(null);
    setElapsed(0);
    setInterrupted(false);
  }, []);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt.current) / 1000);
      setElapsed(Math.min(s, max));
      if (s >= max) finish();
    }, 250);
    return () => clearInterval(id);
  }, [recording, max, finish]);

  // Leaving the screen mid-recording: drop it quietly.
  useEffect(
    () => () => {
      const r = rec.current;
      if (!r) return;
      r.onstop = null;
      r.ondataavailable = null;
      try {
        r.stop();
      } catch {
        /* already stopped */
      }
      rec.current = null;
    },
    [],
  );

  return { recording, elapsed, canStop: recording && elapsed >= min, take, interrupted, start, stop, clear };
}
