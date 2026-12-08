export interface Shot { id: string; blob: Blob; url: string; text: string }

/** Mở được camera ngay trong app không (cần HTTPS + trình duyệt hỗ trợ). */
export const canUseInAppCamera = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window !== 'undefined' && window.isSecureContext
