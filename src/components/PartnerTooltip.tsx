import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Anchor, PlacedBox, placeBox } from '../utils/placeBox';

interface PartnerTooltipProps {
  name: string;
  tooltip: string;
  link?: string;
  /** The logo this belongs to. */
  anchor: Anchor;
  show: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

const PartnerTooltip: React.FC<PartnerTooltipProps> = ({ 
  name, 
  tooltip, 
  link, 
  anchor, 
  show,
  onMouseEnter,
  onMouseLeave 
}) => {
  const box = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<PlacedBox | null>(null);
  // From one logo to the next it slides. When it appears it is simply there.
  const [slides, setSlides] = useState(false);

  // Its height depends on the text, so it is measured before it is shown.
  useLayoutEffect(() => {
    if (!show || !box.current) {
      setPlaced(null);
      return;
    }
    const { width, height } = box.current.getBoundingClientRect();
    setPlaced(placeBox(anchor, { width, height }, {
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
    }));
  }, [show, anchor, tooltip]);

  // Only once it stands at its first place, so it does not come from the corner of the window.
  // Reading its position makes the browser take note of that place before the slide is switched on.
  useEffect(() => {
    box.current?.getBoundingClientRect();
    setSlides(placed !== null);
  }, [placed]);

  if (!show) return null;

  const motion = slides ? 'transition-[top,left] duration-300' : '';
  const arrowEdge = placed?.below ? 'bottom-full border-b-white/90' : 'top-full border-t-white/90';
  const arrowFill = placed?.below ? 'bottom-full mb-[-2px] border-b-blue-200/50' : 'top-full mt-[-2px] border-t-blue-200/50';

  return createPortal(
    <div 
      ref={box}
      data-testid="partner-tooltip"
      className={`fixed bg-white/90 backdrop-blur-lg text-gray-800 text-xs rounded-2xl py-4 px-5 w-[280px] shadow-xl border border-blue-200/50 z-[100] ${motion}`}
      style={{ 
        top: `${placed?.top ?? 0}px`,
        left: `${placed?.left ?? 0}px`,
        visibility: placed ? 'visible' : 'hidden',
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="font-semibold text-base mb-3 text-center bg-gradient-to-r from-blue-600 to-blue-700 bg-clip-text text-transparent">
        {name}
      </div>
      <div className="text-center mb-4 text-gray-600 leading-relaxed">
        {tooltip}
      </div>
      {link && (
        <>
          <div className="border-t border-blue-100/50 my-3"></div>
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-center text-blue-600 hover:text-blue-800 font-medium text-sm transition-colors duration-300 hover:scale-105 transform"
          >
            Read more →
          </a>
        </>
      )}
      {/* Tooltip arrow */}
      <div style={{ left: placed?.arrow }} className={`absolute transform -translate-x-1/2 border-8 border-transparent ${motion} ${arrowEdge}`}/>
      <div style={{ left: placed?.arrow }} className={`absolute transform -translate-x-1/2 border-8 border-transparent ${motion} ${arrowFill}`}/>
    </div>,
    document.body
  );
};

export default PartnerTooltip; 