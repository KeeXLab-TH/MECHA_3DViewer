import React, { useEffect, useState } from 'react';

interface LoadingCardProps {
  title: string;
  stage: string;
  startedAt: number;
}

export const LoadingCard: React.FC<LoadingCardProps> = ({ title, stage, startedAt }) => {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 200);
    return () => clearInterval(t);
  }, [startedAt]);

  return (
    <div className="loading-wrap" role="status" aria-live="polite">
      <div className="loading-card glass">
        <div className="loading-head">
          <div className="orb" />
          <div className="loading-text">
            <strong>{title}</strong>
            <span>{stage}</span>
          </div>
          <span className="loading-time">{elapsed.toFixed(1)} วิ</span>
        </div>
        <div className="progress">
          <div className="progress-bar" />
        </div>
      </div>
    </div>
  );
};
