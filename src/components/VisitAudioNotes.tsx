"use client";

import { useEffect, useRef, useState } from "react";

type AudioNote = {
  id: string;
  audioUrl: string | null;
  transcript: string;
  duration: number | null;
  createdAt: string;
};

type SpeechRecognitionResult = { 0: { transcript: string } };
type SpeechRecognitionEvent = { results: ArrayLike<SpeechRecognitionResult> };
type SpeechRecognitionError = { error: string };
type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionError) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_DURATION_SECONDS = 10 * 60;

function formatDuration(seconds: number | null) {
  if (!seconds) return "Duration unavailable";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function speechErrorMessage(error: string) {
  if (error === "not-allowed" || error === "service-not-allowed") {
    return "Speech recognition permission was denied. You can type the transcript manually.";
  }
  if (error === "network") {
    return "The browser speech service is unavailable. You can type the transcript manually.";
  }
  if (error === "no-speech") return "No speech was detected yet. You can continue recording or type the transcript.";
  return "Speech recognition stopped. You can type or edit the transcript before saving.";
}

export function VisitAudioNotes({
  visitId,
  patientId,
  initialNotes,
  transcript,
  onTranscriptChange,
  onTranscriptSaved,
  onRecordingChange,
  onAudioPendingChange,
}: {
  visitId: string | null;
  patientId?: string;
  initialNotes: AudioNote[];
  transcript: string;
  onTranscriptChange: (transcript: string) => void;
  onTranscriptSaved?: (transcript: string) => void;
  onRecordingChange?: (recording: boolean) => void;
  onAudioPendingChange?: (pending: boolean) => void;
}) {
  const [notes, setNotes] = useState(initialNotes);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [consent, setConsent] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mediaRecorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const startedAt = useRef(0);
  const transcriptRef = useRef(transcript);
  const transcriptBase = useRef("");

  useEffect(() => {
    if (!patientId) return;
    let active = true;
    void fetch(`/api/patients/${encodeURIComponent(patientId)}/audio-notes`)
      .then(async (response) => {
        const result = await response.json() as { error?: string; notes?: AudioNote[] };
        if (!response.ok || !result.notes) throw new Error(result.error || "Could not load patient audio notes.");
        if (active) setNotes(result.notes);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Could not load patient audio notes.");
      });
    return () => {
      active = false;
    };
  }, [patientId]);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    if (!audioBlob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(audioBlob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [audioBlob]);

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      const seconds = Math.round((Date.now() - startedAt.current) / 1000);
      setElapsed(seconds);
      if (seconds >= MAX_DURATION_SECONDS) {
        if (mediaRecorder.current?.state === "recording") mediaRecorder.current.stop();
        try {
          recognition.current?.stop();
        } catch {
          setNotice("Speech recognition stopped. You can edit the transcript before saving.");
        }
        recognition.current = null;
        setRecording(false);
        setNotice("The 10-minute recording limit was reached.");
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => () => {
    if (mediaRecorder.current?.state === "recording") {
      mediaRecorder.current.onstop = null;
      mediaRecorder.current.stop();
    }
    try {
      recognition.current?.stop();
    } catch {
      recognition.current = null;
    }
    stream.current?.getTracks().forEach((track) => track.stop());
  }, []);

  function releaseMicrophone() {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  async function startRecording() {
    setError("");
    setNotice("");
    if (audioBlob) {
      setError("Save or discard the current recording before starting another.");
      return;
    }
    if (!consent) {
      setError("Confirm that the client or guardian has agreed to recording and browser speech recognition.");
      return;
    }
    setAudioBlob(null);
    onAudioPendingChange?.(false);
    setDuration(0);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Audio recording is not supported in this browser. Try a current version of Chrome, Edge, or Safari.");
      return;
    }

    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = audioStream;
      const preferredType = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = preferredType
        ? new MediaRecorder(audioStream, { mimeType: preferredType })
        : new MediaRecorder(audioStream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        setAudioBlob(blob);
        onRecordingChange?.(false);
        onAudioPendingChange?.(true);
        const seconds = Math.min(MAX_DURATION_SECONDS, Math.max(1, Math.round((Date.now() - startedAt.current) / 1000)));
        setDuration(seconds);
        releaseMicrophone();
      };
      mediaRecorder.current = recorder;

      const SpeechRecognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
      if (SpeechRecognition) {
        const speech = new SpeechRecognition();
        let restartAttempts = 0;
        speech.continuous = true;
        speech.interimResults = true;
        speech.lang = navigator.language || "en";
        speech.onresult = (event) => {
          restartAttempts = 0;
          const spokenText = Array.from(event.results).map((result) => result[0]?.transcript ?? "").join(" ").trim();
          const nextTranscript = [transcriptBase.current, spokenText].filter(Boolean).join("\n");
          transcriptRef.current = nextTranscript;
          onTranscriptChange(nextTranscript);
        };
        speech.onerror = (event) => setNotice(speechErrorMessage(event.error));
        speech.onend = () => {
          if (mediaRecorder.current?.state !== "recording" || recognition.current !== speech) return;
          transcriptBase.current = transcriptRef.current.trim();
          restartAttempts += 1;
          if (restartAttempts > 3) {
            setNotice("Browser speech recognition stopped. Type or edit the transcript before saving.");
            return;
          }
          window.setTimeout(() => {
            if (mediaRecorder.current?.state !== "recording" || recognition.current !== speech) return;
            try {
              speech.start();
            } catch {
              setNotice("Browser speech recognition stopped. Type or edit the transcript before saving.");
            }
          }, 250);
        };
        recognition.current = speech;
      } else {
        recognition.current = null;
        setNotice("Automatic speech recognition is not supported in this browser. Record the audio and type its transcript below.");
      }

      startedAt.current = Date.now();
      transcriptBase.current = transcriptRef.current.trim();
      setElapsed(0);
      recorder.start();
      try {
        recognition.current?.start();
      } catch {
        recognition.current = null;
        setNotice("Automatic speech recognition could not start. You can type the transcript manually.");
      }
      setRecording(true);
      onRecordingChange?.(true);
    } catch (recordingError) {
      releaseMicrophone();
      onRecordingChange?.(false);
      setError(recordingError instanceof Error && recordingError.name === "NotAllowedError"
        ? "Microphone access was denied. Allow microphone access in your browser settings and try again."
        : "Could not start recording. Check microphone access and try again.");
    }
  }

  function stopRecording() {
    if (mediaRecorder.current?.state === "recording") mediaRecorder.current.stop();
    try {
      recognition.current?.stop();
    } catch {
      setNotice("Speech recognition stopped. You can edit the transcript before saving.");
    }
    recognition.current = null;
    setRecording(false);
    onRecordingChange?.(false);
  }

  async function saveRecording() {
    setError("");
    const text = transcript.trim();
    if (!audioBlob) {
      setError("Record an audio note before saving.");
      return;
    }
    if (!text) {
      setError("Add or transcribe the note text before saving.");
      return;
    }
    if (!visitId && !patientId) {
      setError("This audio note is not attached to a patient or visit.");
      return;
    }
    if (duration > MAX_DURATION_SECONDS) {
      setError("Audio notes must be 10 minutes or shorter.");
      return;
    }
    if (audioBlob.size > MAX_AUDIO_BYTES) {
      setError("The recording is larger than 15 MB. Record a shorter note and try again.");
      return;
    }
    setSaving(true);
    try {
      const form = new FormData();
      const contentType = audioBlob.type.split(";")[0] || "audio/webm";
      const extension = contentType === "audio/mp4" ? "mp4" : contentType === "audio/ogg" ? "ogg" : "webm";
      form.append("audio", audioBlob, `visit-note.${extension}`);
      form.append("transcript", text);
      form.append("duration", String(duration));
      const endpoint = visitId
        ? `/api/visits/${encodeURIComponent(visitId)}/audio-notes`
        : `/api/patients/${encodeURIComponent(patientId!)}/audio-notes`;
      const response = await fetch(endpoint, {
        method: "POST",
        body: form,
      });
      const result = await response.json() as { error?: string; note?: AudioNote };
      if (!response.ok || !result.note) throw new Error(result.error || "Could not save the audio note.");
      const savedNote = result.note;
      setNotes((current) => [savedNote, ...current]);
      onTranscriptSaved?.(text);
      setAudioBlob(null);
      onAudioPendingChange?.(false);
      setDuration(0);
      setConsent(false);
      if (!result.note.audioUrl) {
        setNotice("The note was saved, but its audio preview is temporarily unavailable. Refresh the visit to try again.");
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save the audio note.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="visit-audio-notes" aria-label="Audio clinical notes">
      <p className="sub">
        Record into the clinical-notes field above. Browser speech recognition may send audio to the browser&apos;s speech service; the saved recording is stored in this practice&apos;s private storage.
      </p>
      {error ? <p className="banner danger" role="alert">{error}</p> : null}
      {notice ? <p className="banner" role="status">{notice}</p> : null}
      {!recording && !audioBlob ? (
        <label className="field">
          <span>
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            {" "}Client or guardian consent obtained for recording and browser speech recognition.
          </span>
        </label>
      ) : null}
      <div className="btn-row">
        {recording ? (
          <button className="btn" type="button" onClick={stopRecording}>Stop recording</button>
        ) : (
          <button className="btn" type="button" onClick={() => void startRecording()}>Start recording</button>
        )}
        {recording ? <span className="sub">Recording… {formatDuration(elapsed)}</span> : null}
      </div>
      {audioBlob ? (
        <div className="list" style={{ padding: 12, marginTop: 10 }}>
          <p className="sub">Recording ready · {formatDuration(duration)} · {Math.ceil(audioBlob.size / 1024)} KB</p>
          {previewUrl ? <audio controls preload="metadata" src={previewUrl} /> : null}
        </div>
      ) : null}
      {(recording || audioBlob) ? (
        <>
          {!recording && audioBlob ? (
            <div className="btn-row">
              <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void saveRecording()}>
                {saving ? "Saving…" : "Save recording"}
              </button>
              <button className="btn" type="button" disabled={saving} onClick={() => {
                setAudioBlob(null);
                onAudioPendingChange?.(false);
                setDuration(0);
              }}>Discard</button>
            </div>
          ) : null}
        </>
      ) : null}
      {notes.length ? (
        <div className="list" style={{ marginTop: 12 }}>
          {notes.map((note) => (
            <article key={note.id} style={{ padding: 12 }}>
              <p className="sub">
                <time dateTime={note.createdAt}>{new Date(note.createdAt).toISOString().replace("T", " ").slice(0, 16)} UTC</time>
                {" · "}{formatDuration(note.duration)}
              </p>
              <p style={{ whiteSpace: "pre-wrap" }}>{note.transcript}</p>
              {note.audioUrl ? <audio controls preload="none" src={note.audioUrl} /> : <p className="sub">Audio preview unavailable.</p>}
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
