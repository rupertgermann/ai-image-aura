import React, { useEffect, useEffectEvent } from 'react';
import { CheckCircle, AlertCircle, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info';

export interface ToastAction {
    label: string;
    onClick: () => void;
}

interface ToastProps {
    action?: ToastAction;
    message: string;
    type: ToastType;
    onClose: () => void;
}

const Toast: React.FC<ToastProps> = ({ message, type, action, onClose }) => {
    const dismiss = useEffectEvent(onClose);
    useEffect(() => {
        if (type === 'error') return;
        const timer = setTimeout(dismiss, 5000);
        return () => clearTimeout(timer);
    }, [message, type]);

    const icons = {
        success: <CheckCircle size={18} className="success-icon" />,
        error: <AlertCircle size={18} className="error-icon" />,
        info: <AlertCircle size={18} className="info-icon" />
    };

    return (
        <div className={`toast ${type}`} role={type === 'error' ? 'alert' : 'status'}>
            {icons[type]}
            <span>
                {message}{' '}
                {action && (
                    <button className="inline-link" onClick={() => { onClose(); action.onClick(); }}>
                        {action.label}
                    </button>
                )}
            </span>
            <button onClick={onClose} className="toast-close" aria-label="Dismiss notification">
                <X size={14} />
            </button>
        </div>
    );
};

export default Toast;
