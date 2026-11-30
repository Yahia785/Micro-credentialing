export interface RecordingStreams {
  webcam: MediaStream;
  screen: MediaStream;
}

let held: RecordingStreams | null = null;

/** The permission page runs before the interview exists: its streams wait here (memory only) for the interview page that takes them. */
export function holdRecordingStreams(streams: RecordingStreams) {
  held = streams;
}

/** Read without clearing, so a double render cannot lose them; the page that owns them then calls clearHeldStreams. */
export function peekRecordingStreams(): RecordingStreams | null {
  return held;
}

export function clearHeldStreams() {
  held = null;
}

export function stopStreams(streams: RecordingStreams | null) {
  streams?.webcam.getTracks().forEach((track) => track.stop());
  streams?.screen.getTracks().forEach((track) => track.stop());
}
