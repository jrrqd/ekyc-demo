import { useEffect, useRef, useState } from 'react';
import { listCameras, openStream, stopStream, watchDeviceChanges, type CameraDevice } from '../session/camera';

type Status = 'pending' | 'ready' | 'denied' | 'empty';

export interface CameraPickerProps {
  value: string | null;
  onChange: (deviceId: string) => void;
  /** Receives the opened stream. Ownership transfers to the caller. */
  onStream: (stream: MediaStream) => void;
  /** Called when the user picks a different camera. */
  onSwitch?: (deviceId: string) => void;
}

const STATUS_MESSAGE: Record<Exclude<Status, 'ready'>, string> = {
  pending: 'Requesting camera access',
  denied: 'Camera access blocked. Allow it in your browser settings to continue.',
  empty: 'No camera detected. Connect one and reload.',
};

export function CameraPicker({ value, onChange, onStream, onSwitch }: CameraPickerProps) {
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [status, setStatus] = useState<Status>('pending');

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onStreamRef = useRef(onStream);
  onStreamRef.current = onStream;
  const onSwitchRef = useRef(onSwitch);
  onSwitchRef.current = onSwitch;
  const currentRef = useRef(value);
  currentRef.current = value;

  useEffect(() => {
    let cancelled = false;

    async function open() {
      let stream: MediaStream;
      try {
        stream = await openStream(null);
      } catch {
        if (!cancelled) setStatus('denied');
        return;
      }

      // If the component unmounted while we were awaiting permission, nobody
      // will ever adopt this stream, so we must release it here. Otherwise it
      // leaks a live camera track.
      if (cancelled) {
        stopStream(stream);
        return;
      }

      const devices = await listCameras();
      if (cancelled) {
        stopStream(stream);
        return;
      }

      setCameras(devices);
      setStatus(devices.length > 0 ? 'ready' : 'empty');

      // Ownership transfers to the parent here. We must NOT stop this stream
      // on unmount: the parent keeps using it for the capture session, and
      // ending its tracks turns the preview black.
      onStreamRef.current(stream);

      if (!currentRef.current && devices.length > 0) {
        onChangeRef.current(devices[0].deviceId);
      }
    }

    void open();

    // On devicechange only re-list. Reopening the camera here would interrupt
    // an in-flight capture and can fail if the device is still held.
    const unwatch = watchDeviceChanges(() => {
      void listCameras().then((devices) => {
        if (cancelled) return;
        setCameras(devices);
        setStatus(devices.length > 0 ? 'ready' : 'empty');
      });
    });

    return () => {
      cancelled = true;
      unwatch();
      // Intentionally does not call stopStream: the stream belongs to the parent.
    };
  }, []);

  if (status !== 'ready') {
    return (
      <p className="camera-status" role="status" data-state={status}>
        {STATUS_MESSAGE[status]}
      </p>
    );
  }

  return (
    <select
      id="camera"
      aria-label="Camera"
      value={value ?? ''}
      onChange={(e) => {
        const id = e.target.value;
        onChange(id);
        // The parent reopens the stream for the new device. Previously the
        // dropdown only changed a label while the feed stayed on the old
        // camera.
        onSwitchRef.current?.(id);
      }}
    >
      {cameras.map((c) => (
        <option key={c.deviceId} value={c.deviceId}>
          {c.label}
        </option>
      ))}
    </select>
  );
}