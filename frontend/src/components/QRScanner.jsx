import React, { useState, useRef } from 'react';
import jsQR from 'jsqr';

/**
 * QRScanner — Image Upload Mode
 * Accepts a QR code image from a file picker and decodes it using jsQR.
 * Validates the CARBOCRED_TX payload format before passing the hash up.
 */
export function QRScanner({ onScanSuccess }) {
    const [preview, setPreview] = useState(null);
    const [status, setStatus] = useState('idle'); // 'idle' | 'decoding' | 'success' | 'error'
    const [errorMsg, setErrorMsg] = useState('');
    const inputRef = useRef(null);
    const canvasRef = useRef(null);

    const reset = () => {
        setPreview(null);
        setStatus('idle');
        setErrorMsg('');
        if (inputRef.current) inputRef.current.value = '';
    };

    const handleFileChange = (e) => {
        const file = e.target.files[0];
        if (!file) return;

        // Only accept images
        if (!file.type.startsWith('image/')) {
            setErrorMsg('Please select a valid image file.');
            setStatus('error');
            return;
        }

        const reader = new FileReader();
        reader.onload = (ev) => {
            const dataUrl = ev.target.result;
            setPreview(dataUrl);
            setStatus('decoding');
            setErrorMsg('');
            decodeQRFromDataUrl(dataUrl);
        };
        reader.readAsDataURL(file);
    };

    const decodeQRFromDataUrl = (dataUrl) => {
        const img = new Image();
        img.onload = () => {
            const canvas = canvasRef.current;
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const imageData = ctx.getImageData(0, 0, img.width, img.height);

            const result = jsQR(imageData.data, imageData.width, imageData.height);

            if (!result) {
                setStatus('error');
                setErrorMsg('No QR code detected in this image. Try a clearer photo.');
                return;
            }

            // Validate CARBOCRED_TX payload
            try {
                const payload = JSON.parse(result.data);
                if (payload.type === 'CARBOCRED_TX' && payload.txHash) {
                    setStatus('success');
                    setErrorMsg('');
                    onScanSuccess(payload.txHash);
                } else {
                    setStatus('error');
                    setErrorMsg('Invalid QR — not a CarboCred transaction receipt.');
                }
            } catch {
                setStatus('error');
                setErrorMsg('Malformed QR payload. This QR cannot be parsed.');
            }
        };
        img.onerror = () => {
            setStatus('error');
            setErrorMsg('Failed to load image. Please try another file.');
        };
        img.src = dataUrl;
    };

    return (
        <div className="qr-card">
            {/* Header */}
            <div className="qr-header">
                <span className="qr-header-icon">🖼️</span>
                <h3 className="qr-header-title">Upload QR Image</h3>
            </div>

            {/* Drop Zone / Preview */}
            <div className="qr-body">
                {!preview ? (
                    <div
                        onClick={() => inputRef.current?.click()}
                        className="qr-dropzone"
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
                        }}
                    >
                        <div className="qr-dropzone-icon">📁</div>
                        <p className="qr-dropzone-title">Click to upload QR image</p>
                        <p className="qr-dropzone-sub">PNG, JPG, WEBP supported</p>
                    </div>
                ) : (
                    <div className="qr-preview-wrap">
                        <img
                            src={preview}
                            alt="Uploaded QR"
                            className="qr-preview-img"
                        />
                        {status === 'decoding' && (
                            <div className="qr-status-decoding">🔍 Scanning for QR code...</div>
                        )}
                        {status === 'success' && (
                            <div className="qr-status-success">
                                <span>✅</span> QR decoded! Verifying on-chain...
                            </div>
                        )}
                        {status === 'error' && (
                            <div className="qr-status-error">
                                <span>❌</span> {errorMsg}
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={reset}
                            className="qr-reset-btn"
                        >
                            Upload a different image
                        </button>
                    </div>
                )}

                {/* Hidden file input */}
                <input
                    ref={inputRef}
                    type="file"
                    accept="image/*"
                    className="qr-hidden"
                    onChange={handleFileChange}
                />

                {/* Hidden canvas for decoding */}
                <canvas ref={canvasRef} className="qr-hidden" />
            </div>

            {/* Footer hint */}
            {!preview && (
                <div className="qr-footer">
                    <p className="qr-footer-text">
                        Upload the QR code image downloaded from the Purchase Success page.
                    </p>
                </div>
            )}
        </div>
    );
}
