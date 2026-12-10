import type { PeerLike } from '../calls/rtc';

export interface DataChannelLike {
  readyState: string;
  bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onbufferedamountlow: (() => void) | null;
  send(d: string | ArrayBufferView | ArrayBuffer): void;
  close(): void;
}

/** The peer connection with data channels (a fake implements it in tests). */
export interface XferPeer extends PeerLike {
  createDataChannel(label: string, o?: { ordered?: boolean }): DataChannelLike;
  ondatachannel: ((e: { channel: DataChannelLike }) => void) | null;
}

export type Phase = 'offered' | 'waiting' | 'connecting' | 'transferring' | 'done' | 'failed' | 'canceled' | 'declined';
export type FailCode = 'timeout' | 'connect' | 'peer_gone' | 'disk' | 'size' | 'protocol' | 'stalled' | 'busy';

export interface XferView {
  phase: Phase;
  /** bytes confirmed written by the receiver (sender) / written to disk (receiver) */
  bytes: number;
  size: number;
  via: 'direct' | 'relay' | null;
  error?: FailCode;
  /** bytes per second, smoothed */
  speed: number;
}
