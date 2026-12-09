import { useState, useCallback, useRef, useEffect } from "react";

export type RecordingState = "idle" | "recording" | "processing" | "error";
export type PermissionState = "granted" | "denied" | "prompt" | "unknown";

interface UseAudioRecorderReturn {
  state: RecordingState;
  error: string | null;
  isSupported: boolean;
  recordingDuration: number;
  permissionState: PermissionState;
  requestPermission: () => Promise<boolean>;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Blob | null>;
  cancelRecording: () => void;
}

const MIN_RECORDING_MS = 700;
const MIN_FILE_SIZE = 2000;

// Use window to store stream so it survives HMR in development
declare global {
  interface Window {
    __audioRecorderStream?: MediaStream;
    __audioRecorderPermissionGranted?: boolean;
  }
}

function getCachedStream(): MediaStream | null {
  return typeof window !== "undefined" ? window.__audioRecorderStream || null : null;
}

function setCachedStream(stream: MediaStream | null) {
  if (typeof window !== "undefined") {
    window.__audioRecorderStream = stream || undefined;
  }
}

function isPermissionGranted(): boolean {
  return typeof window !== "undefined" ? window.__audioRecorderPermissionGranted === true : false;
}

function setPermissionGranted(granted: boolean) {
  if (typeof window !== "undefined") {
    window.__audioRecorderPermissionGranted = granted;
  }
}

function getFilenameFromMime(mimeType: string): string {
  if (mimeType.includes("mp4") || mimeType.includes("m4a") || mimeType.includes("x-m4a")) {
    return "voice.mp4";
  }
  if (mimeType.includes("webm")) {
    return "voice.webm";
  }
  if (mimeType.includes("ogg")) {
    return "voice.ogg";
  }
  if (mimeType.includes("wav") || mimeType.includes("wave")) {
    return "voice.wav";
  }
  return "voice.dat";
}

export function useAudioRecorder(): UseAudioRecorderReturn {
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [permissionState, setPermissionState] = useState<PermissionState>("unknown");
  
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const startTimeRef = useRef<number>(0);
  const durationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  
  const isSupported = typeof navigator !== "undefined" && 
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== "undefined";

  // Check permission status on mount
  useEffect(() => {
    if (!isSupported) return;
    
    // Check if we already have permission cached
    if (isPermissionGranted()) {
      setPermissionState("granted");
      return;
    }
    
    // Use Permissions API if available
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "microphone" as PermissionName })
        .then((result) => {
          setPermissionState(result.state as PermissionState);
          if (result.state === "granted") {
            setPermissionGranted(true);
          }
          // Listen for permission changes
          result.onchange = () => {
            setPermissionState(result.state as PermissionState);
            if (result.state === "granted") {
              setPermissionGranted(true);
            }
          };
        })
        .catch(() => {
          // Permissions API not supported for microphone
          setPermissionState("unknown");
        });
    }
  }, [isSupported]);

  // Release microphone when app goes to background (PWA support)
  useEffect(() => {
    const releaseStream = () => {
      if (document.visibilityState === "hidden") {
        const cachedStream = getCachedStream();
        if (cachedStream) {
          if (import.meta.env.DEV) {
            console.log("[AudioRecorder] Releasing stream on visibility hidden");
          }
          cachedStream.getTracks().forEach(t => t.stop());
          setCachedStream(null);
        }
        if (streamRef.current) {
          streamRef.current.getTracks().forEach(t => t.stop());
          streamRef.current = null;
        }
      }
    };

    document.addEventListener("visibilitychange", releaseStream);
    document.addEventListener("pagehide", releaseStream);

    return () => {
      document.removeEventListener("visibilitychange", releaseStream);
      document.removeEventListener("pagehide", releaseStream);
    };
  }, []);

  // Request permission without starting recording
  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (!isSupported) return false;
    
    // Check if cached stream is still valid
    const cachedStream = getCachedStream();
    const tracks = cachedStream?.getAudioTracks() || [];
    const hasLiveTracks = tracks.length > 0 && tracks.every(t => t.readyState === "live");
    
    if (isPermissionGranted() && cachedStream?.active && hasLiveTracks) {
      setPermissionState("granted");
      return true;
    }
    
    try {
      // Clean up stale stream
      if (cachedStream) {
        cachedStream.getTracks().forEach(t => t.stop());
        setCachedStream(null);
      }
      
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        } 
      });
      
      // Cache the stream for reuse
      setCachedStream(stream);
      setPermissionGranted(true);
      setPermissionState("granted");
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("NotAllowed") || message.includes("Permission denied") || message.includes("not allowed")) {
        setPermissionState("denied");
      }
      return false;
    }
  }, [isSupported]);

  const startRecording = useCallback(async () => {
    if (!isSupported) {
      setError("Audio recording is not supported in this browser");
      setState("error");
      return;
    }

    try {
      setError(null);
      audioChunksRef.current = [];
      setRecordingDuration(0);
      
      // Reuse cached stream if available, active, and has live tracks
      let stream: MediaStream;
      const cachedStream = getCachedStream();
      const tracks = cachedStream?.getAudioTracks() || [];
      const hasLiveTracks = tracks.length > 0 && tracks.every(t => t.readyState === "live");
      
      if (cachedStream && cachedStream.active && hasLiveTracks) {
        stream = cachedStream;
        if (import.meta.env.DEV) {
          console.log("[AudioRecorder] Reusing cached stream");
        }
      } else {
        // Clean up old stream if any
        if (cachedStream) {
          cachedStream.getTracks().forEach(t => t.stop());
          setCachedStream(null);
        }
        
        if (import.meta.env.DEV) {
          console.log("[AudioRecorder] Requesting new stream (no valid cached stream)");
        }
        stream = await navigator.mediaDevices.getUserMedia({ 
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          } 
        });
        setCachedStream(stream);
        setPermissionGranted(true);
        setPermissionState("granted");
      }
      streamRef.current = stream;
      
      // Let the browser choose the best format - do NOT force mimeType
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      startTimeRef.current = Date.now();
      
      if (import.meta.env.DEV) {
        console.log("[AudioRecorder] Started with mimeType:", mediaRecorder.mimeType);
      }
      
      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };
      
      mediaRecorder.onerror = (event) => {
        console.error("[AudioRecorder] Error:", event);
        setError("Recording error occurred");
        setState("error");
        if (durationIntervalRef.current) {
          clearInterval(durationIntervalRef.current);
          durationIntervalRef.current = null;
        }
      };
      
      // Track duration
      durationIntervalRef.current = setInterval(() => {
        const elapsed = Date.now() - startTimeRef.current;
        setRecordingDuration(elapsed);
      }, 100);
      
      mediaRecorder.start(250);
      setState("recording");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to access microphone";
      console.error("[AudioRecorder] Start error:", err);
      
      if (message.includes("NotAllowed") || message.includes("Permission denied") || message.includes("not allowed")) {
        setError("Microphone access denied. Please allow microphone access in your browser settings.");
      } else {
        setError(message);
      }
      setState("error");
    }
  }, [isSupported]);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const mediaRecorder = mediaRecorderRef.current;
      const stream = streamRef.current;
      
      // Clear duration interval
      if (durationIntervalRef.current) {
        clearInterval(durationIntervalRef.current);
        durationIntervalRef.current = null;
      }
      
      if (!mediaRecorder || mediaRecorder.state === "inactive") {
        resolve(null);
        return;
      }
      
      // Check minimum recording duration
      const recordingTime = Date.now() - startTimeRef.current;
      if (recordingTime < MIN_RECORDING_MS) {
        if (import.meta.env.DEV) {
          console.log("[AudioRecorder] Recording too short:", recordingTime, "ms");
        }
        // Wait until minimum duration is reached
        const waitTime = MIN_RECORDING_MS - recordingTime;
        setTimeout(() => {
          mediaRecorder.stop();
        }, waitTime);
      } else {
        mediaRecorder.stop();
      }
      
      setState("processing");
      
      mediaRecorder.onstop = () => {
        const mimeType = mediaRecorder.mimeType || "audio/webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        const filename = getFilenameFromMime(mimeType);
        
        if (import.meta.env.DEV) {
          console.log("[AudioRecorder] Blob created:", {
            type: audioBlob.type,
            size: audioBlob.size,
            chunks: audioChunksRef.current.length,
            filename,
            recordingTime: Date.now() - startTimeRef.current,
          });
        }
        
        audioChunksRef.current = [];
        
        // Stop and release the stream immediately to avoid iOS microphone toggle sounds
        // Permission is remembered, so next recording will get a fresh stream quickly
        if (stream) {
          stream.getTracks().forEach(t => t.stop());
        }
        streamRef.current = null;
        setCachedStream(null);
        
        // Check minimum file size
        if (audioBlob.size < MIN_FILE_SIZE) {
          setError("No audio captured. Try speaking louder or longer.");
          setState("error");
          resolve(null);
          return;
        }
        
        resolve(audioBlob);
      };
    });
  }, []);

  const cancelRecording = useCallback(() => {
    const mediaRecorder = mediaRecorderRef.current;
    
    if (durationIntervalRef.current) {
      clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }
    
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    }
    
    // Stop and release the stream to avoid iOS microphone toggle sounds
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    const cachedStream = getCachedStream();
    if (cachedStream) {
      cachedStream.getTracks().forEach(t => t.stop());
      setCachedStream(null);
    }
    
    audioChunksRef.current = [];
    setRecordingDuration(0);
    setState("idle");
    setError(null);
  }, []);

  return {
    state,
    error,
    isSupported,
    recordingDuration,
    permissionState,
    requestPermission,
    startRecording,
    stopRecording,
    cancelRecording,
  };
}
