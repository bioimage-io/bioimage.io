import { useEffect } from 'react';

interface SnackbarProps {
  message: string;
  isOpen: boolean;
  /** Changes per message, so the same text shown twice restarts the timer. */
  messageId?: number;
  onClose: () => void;
  type?: 'error' | 'success' | 'info';
  duration?: number;
}

const Snackbar: React.FC<SnackbarProps> = ({
  message, 
  isOpen, 
  onClose, 
  type = 'error',
  duration = 3000,
  messageId,
}: SnackbarProps) => {
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        onClose();
      }, duration);

      return () => clearTimeout(timer);
    }
  }, [isOpen, duration, onClose, messageId]);

  if (!isOpen) return null;

  const bgColor = {
    error: 'bg-red-500',
    success: 'bg-green-500',
    info: 'bg-blue-500'
  }[type];

  return (
    <div className="fixed bottom-4 left-1/2 transform -translate-x-1/2 z-50" role="status" aria-live="polite" data-testid="toast">
      <div className={`${bgColor} text-white px-6 py-3 rounded-lg shadow-lg 
        flex items-center transition-opacity duration-300 ease-in-out`}>
        <span>{message}</span>
      </div>
    </div>
  );
}; 

export default Snackbar;