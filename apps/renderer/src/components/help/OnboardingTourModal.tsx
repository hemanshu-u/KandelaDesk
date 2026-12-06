import {
  ChevronLeft,
  ChevronRight,
  Play,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { NavPage } from '../Sidebar';
import { ONBOARDING_TOUR_STEPS } from './tourSteps';

interface OnboardingTourModalProps {
  open: boolean;
  onComplete: () => void;
  onSkip: () => void;
  onNavigate?: (page: NavPage) => void;
}

export function OnboardingTourModal({
  open,
  onComplete,
  onSkip,
  onNavigate,
}: OnboardingTourModalProps) {
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onSkip();
      } else if (e.key === 'ArrowRight') {
        setStepIdx((prev) => Math.min(ONBOARDING_TOUR_STEPS.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        setStepIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onSkip]);

  if (!open) return null;

  const step = ONBOARDING_TOUR_STEPS[stepIdx] ?? ONBOARDING_TOUR_STEPS[0];
  if (!step) return null;
  const Icon = step.icon;
  const isFirst = stepIdx === 0;
  const isLast = stepIdx === ONBOARDING_TOUR_STEPS.length - 1;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Trading Astra Guided Tour"
      data-testid="onboarding-tour-modal"
    >
      <div className="modal-card modal-card-md tour-modal-card">
        <div className="modal-header">
          <div className="tour-step-badge-row">
            <span className="badge badge-accent">
              Step {stepIdx + 1} of {ONBOARDING_TOUR_STEPS.length}
            </span>
            <h2 className="modal-title">{step.title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Skip Guided Tour"
            onClick={onSkip}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="tour-body">
          <div className="tour-hero">
            <div className="tour-hero-icon">
              <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
            </div>
            <div>
              <h3 className="tour-subtitle">{step.subtitle}</h3>
              <p className="tour-desc">{step.description}</p>
            </div>
          </div>

          <div className="tour-tip-box">
            <strong>Tip:</strong> {step.tip}
          </div>

          <div className="tour-dots" role="tablist" aria-label="Tour steps">
            {ONBOARDING_TOUR_STEPS.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={idx === stepIdx}
                aria-label={`Go to step ${idx + 1}: ${item.title}`}
                className={`tour-dot ${idx === stepIdx ? 'is-active' : ''}`}
                onClick={() => setStepIdx(idx)}
              />
            ))}
          </div>
        </div>

        <div className="modal-footer tour-footer">
          <div className="actions-row">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="tour-skip-btn"
              onClick={onSkip}
            >
              Skip Tour
            </button>
            {onNavigate && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onNavigate(step.navTarget)}
              >
                <Play size={12} aria-hidden="true" />
                <span>{step.ctaLabel}</span>
              </button>
            )}
          </div>

          <div className="actions-row">
            <button
              type="button"
              className="btn btn-sm"
              disabled={isFirst}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>Previous</span>
            </button>
            {isLast ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="tour-finish-btn"
                onClick={onComplete}
              >
                Finish Tour
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="tour-next-btn"
                onClick={() =>
                  setStepIdx((i) => Math.min(ONBOARDING_TOUR_STEPS.length - 1, i + 1))
                }
              >
                <span>Next</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
