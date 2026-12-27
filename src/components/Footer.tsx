import React, { useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';

const footerLinks = [
  {
    label: "We receive funding through the AI4Life project with support from the European Union's Horizon Europe research and innovation programme under grant agreement number 101057970",
    href: "https://ai4life.eurobioimaging.eu/",
    icon: "/static/img/AI4Life-logo-giraffe.png",
    caption: "AI4Life"
  },
  {
    label: "Ask a question on image.sc forum",
    href: "https://forum.image.sc/tag/bioimageio",
    icon: "/static/img/imagesc-logo.png",
    caption: "Question"
  },
  {
    label: "Give us some feedback through this Google Form",
    href: "https://forms.gle/CA1yK4pUKMqBPtso8",
    icon: "/static/img/feedback-icon.png",
    caption: "Feedback Form"
  },
  {
    label: "This is an approved de.NBI service. Please help us improve by taking our short user survey.",
    href: "https://de.surveymonkey.com/r/denbi-service?sc=hd-hub&tool=bioimage.io",
    icon: "/static/img/denbi-logo-color.svg",
    caption: "de.NBI Survey"
  },
  {
    label: "Join our weekly community meetings every Wednesday 4PM CET",
    href: "#",
    icon: "/static/img/meeting-icon.png",
    caption: "Weekly Meetings",
    isDialog: true
  },
  {
    label: "Send us a message",
    href: "https://oeway.typeform.com/to/K3j2tJt7",
    icon: "/static/img/contact.png",
    caption: "Contact Us"
  },
  {
    label: "Github Repository",
    href: "https://github.com/bioimage-io/bioimage.io",
    icon: "/static/img/github.png",
    caption: "Source Code"
  }
];

const Footer: React.FC = () => {
  const [showMeetingDialog, setShowMeetingDialog] = React.useState(false);

  // WHICH hover text is visible, as one value rather than as a CSS coincidence.
  //
  // Two CSS variants were tried here and both leaked a second hover text.
  // group-focus-within fired on a mouse click, and group-has-[:focus-visible]
  // looked right until you notice that :focus-visible is not a property of how
  // focus ARRIVED: Chromium turns it on for the already-focused element the
  // moment any key is pressed. So clicking a card, pressing a scroll key, then
  // pointing at a second card showed both.
  //
  // One index, or null, makes "exactly one" true by construction instead of
  // emergent from several independent selectors. Pointing at a card always wins
  // over focus, because setting the index is the last thing that happens.
  const [activeTip, setActiveTip] = React.useState<number | null>(null);

  const showTip = useCallback((index: number) => {
    setActiveTip(index);
  }, []);

  const hideTip = useCallback((index: number) => {
    setActiveTip((current) => (current === index ? null : current));
  }, []);

  // Keep a hover text inside the viewport.
  //
  // The tooltip is centred on its own card, so a wide one over a card near the
  // screen edge hangs off it. No max-width alone fixes that: at 375 the cards
  // sit two to a row, and a tooltip centred on the left card overflows to the
  // left however narrow it is. So measure the rendered box and shift it back by
  // however much it sticks out, which is the only thing that holds at every
  // width and for every label length.
  const tipRefs = useRef<Array<HTMLDivElement | null>>([]);

  const clampTip = useCallback((index: number) => {
    const tip = tipRefs.current[index];
    if (!tip) return;
    tip.style.transform = "translateX(-50%)";      // start from centred
    const margin = 8;
    // Not `window.innerWidth`: on a phone that grows with whatever sticks out of the page, so a
    // tooltip measured against it was allowed to go on sticking out.
    const viewport = document.documentElement.clientWidth;
    const box = tip.getBoundingClientRect();
    let shift = 0;
    if (box.left < margin) {
      shift = margin - box.left;
    } else if (box.right > viewport - margin) {
      shift = (viewport - margin) - box.right;
    }
    tip.style.transform = `translateX(calc(-50% + ${Math.round(shift)}px))`;
  }, []);

  // Clamp every tooltip on mount and whenever the viewport changes, not only when one opens.
  //
  // A CLOSED tooltip is `opacity-0` and `pointer-events-none`, but it is still laid out, so it
  // still contributes to the document's scroll width. Clamping only on hover left every closed
  // tooltip sitting at its unclamped, centred position, and on a narrow screen that reaches past
  // the right edge of the page. Measured on a model page at a 390px viewport: the de.NBI
  // tooltip's box ended at x=439 while closed, and the document's scrollWidth was 439 against a
  // 390 viewport, so the whole site scrolled sideways by 49px on every page that renders this
  // footer. Nobody could see what was dragging the page across, because the thing doing it is
  // invisible until hovered.
  //
  // Clamping on mount fixes that at the source: a closed tooltip is already inside the viewport,
  // so it widens nothing, and the hover handlers still re-clamp in case the layout moved since.
  useEffect(() => {
    const clampAll = () => {
      // Iterate the LINK list, not `tipRefs.current`: that array is filled by callback refs and
      // `forEach` skips holes, so a tooltip whose ref had not been assigned yet would be left
      // unclamped and would go on widening the page.
      footerLinks.forEach((_, index) => clampTip(index));
    };
    clampAll();
    window.addEventListener('resize', clampAll);
    return () => window.removeEventListener('resize', clampAll);
  }, [clampTip]);

  const handleLinkClick = (link: typeof footerLinks[0], event: React.MouseEvent) => {
    if (link.isDialog) {
      event.preventDefault();
      setShowMeetingDialog(true);
    }
  };

  return (
    <>
      <footer className="w-full py-12 px-4 mt-16 bg-gradient-to-b from-blue-100/60 via-purple-100/40 to-cyan-100/50 backdrop-blur-sm border-t border-blue-200/50">
        <div className="max-w-[1400px] mx-auto">
          {/* Links Section */}
          <div className="flex flex-wrap justify-center items-start gap-6 mb-12">
            {footerLinks.map((link, index) => (
              <div key={index} className="w-36 sm:w-44 text-center flex-shrink-0">
                <div
                  className="group relative h-full"
                  onMouseEnter={() => { showTip(index); clampTip(index); }}
                  onMouseLeave={() => hideTip(index)}
                  onFocus={() => { showTip(index); clampTip(index); }}
                  onBlur={() => hideTip(index)}
                >
                  <a
                    href={link.href}
                    target={link.isDialog ? undefined : "_blank"}
                    rel={link.isDialog ? undefined : "noopener noreferrer"}
                    onClick={(event) => handleLinkClick(link, event)}
                    aria-describedby={`footer-tip-${index}`}
                    className="block w-full h-full p-4 rounded-2xl bg-white/60 backdrop-blur-sm border border-white/50 hover:bg-white/80 hover:border-blue-200/60 hover:shadow-lg transition-all duration-300 hover:scale-105 hover:-translate-y-1 cursor-pointer"
                  >
                    <figure className="flex flex-col items-center">
                      <img
                        src={link.icon}
                        alt={link.caption}
                        className="h-[45px] w-auto object-contain mb-3 group-hover:scale-110 transition-transform duration-300"
                      />
                      <figcaption className="text-sm text-gray-700 font-medium hidden md:block group-hover:text-blue-600 transition-colors duration-300">
                        {link.caption}
                      </figcaption>
                    </figure>
                  </a>
                  <div
                    ref={(node) => { tipRefs.current[index] = node; }}
                    id={`footer-tip-${index}`}
                    role="tooltip"
                    style={{ transform: "translateX(-50%)" }}
                    className={`${activeTip === index ? "opacity-100" : "opacity-0"} transition-opacity pointer-events-none absolute bottom-full left-1/2 mb-3 px-4 py-3 bg-gray-900/90 backdrop-blur-sm text-white text-xs rounded-xl shadow-xl w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal text-left leading-snug z-10 border border-gray-700/50`}
                  >
                    <span data-tip-text>{link.label}</span>
                    <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900/90"/>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Content Section */}
          <div className="text-center space-y-8 max-w-4xl mx-auto">
            <div className="bg-white/60 backdrop-blur-sm rounded-2xl border border-white/50 p-8  transition-all duration-300">
              {/* Made with love */}
              <div className="mb-6">
                <p className="text-lg font-semibold text-gray-700 mb-4">
                  Made with <span role="img" aria-label="love" className="text-red-500 animate-pulse">❤️</span> by the BioImage Model Zoo community
                </p>
              </div>
              
              <img
                src="/static/img/EuropeanFlag-Funded by the EU-POS.jpg"
                alt="Funded by the European Union"
                className="w-full max-w-xs mx-auto mb-6 rounded-xl transition-shadow duration-300"
              />
              
              <p className="text-base text-gray-700 leading-relaxed px-4 mb-4 font-medium">
                BioImage.IO -- a collaborative effort to bring AI models to the bioimaging community, powered by the AI4Life consortium
              </p>
              
              <p className="text-sm text-gray-600 leading-relaxed px-4">
                AI4Life receives funding from the European Union's Horizon Europe research and innovation programme under grant agreement number 101057970. Views and opinions expressed are however those of the author(s) only and do not necessarily reflect those of the European Union or the European Research Council Executive Agency. Neither the European Union nor the granting authority can be held responsible for them.
              </p>
            </div>

            {/* License and Terms */}
            <div className="bg-white/60 backdrop-blur-sm rounded-2xl border border-white/50 p-6  transition-all duration-300">
              <div className="flex flex-col items-center justify-center space-y-3">
                {/*
                  This sentence must not drift from docs/terms_of_service.md, which is the
                  canonical statement (see GH #13). The ToS reserves all rights unless content
                  is explicitly licensed; the footer previously claimed the opposite default
                  (CC-BY 4.0 unless specified otherwise) and the two contradicted each other on
                  every page. Deliberately says nothing about what a resource's own licence
                  covers -- that question is still open on GH #13.
                */}
                <p className="text-sm text-gray-700">
                  All rights to site content are reserved unless the content is explicitly licensed.
                </p>
                <p className="text-sm text-gray-700">
                  <Link 
                    to="/toc" 
                    className="text-blue-600 hover:text-blue-800 font-medium hover:underline transition-all duration-300 hover:scale-105 transform inline-block"
                  >
                    Terms of Service
                  </Link>
                </p>
                <div className="pt-2">
                  <a 
                    href="https://www.netlify.com" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="inline-block hover:opacity-80 transition-opacity duration-300"
                  >
                    <img
                      src="https://www.netlify.com/img/global/badges/netlify-color-accent.svg"
                      alt="Deploys by Netlify"
                      className="h-8 w-auto object-contain"
                    />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </footer>

      {/* Weekly Meetings Dialog */}
      {showMeetingDialog && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div role="dialog" aria-modal="true" aria-label="Weekly meetings" className="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-8 relative">
            <button
              onClick={() => setShowMeetingDialog(false)}
              className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 transition-colors duration-300"
              aria-label="Close dialog"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            
            <div className="text-center">
              <h3 className="text-xl font-semibold text-gray-800 mb-4">📅 Weekly Community Meetings</h3>
              <div className="space-y-3 text-gray-600">
                <p className="font-medium">🗓️ The BioImage.IO team will meet every Wednesday 4PM CET.</p>
                <p className="font-bold text-blue-600 text-lg">🎉 Everyone is welcome to join! 🎉</p>
                <p>📢 We will provide community-friendly updates on new features, changes, announcements, discussions etc.</p>
                
                <div className="bg-gray-50 p-4 rounded-lg mt-4">
                  <p className="font-medium text-gray-700 mb-2">🔗 Zoom Meeting Link:</p>
                  <p className="text-sm text-gray-600 break-all mb-3">
                    https://kth-se.zoom.us/j/65777152331
                  </p>
                  <a 
                    href="https://kth-se.zoom.us/j/65777152331" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="inline-block bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700 transition-colors duration-300 font-medium"
                  >
                    🎥 Join Zoom Meeting
                  </a>
                </div>
                
                <div className="mt-4">
                  <a 
                    href="https://github.com/bioimage-io/bioimage.io/issues/3" 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="inline-block bg-gray-600 text-white px-6 py-2 rounded-lg hover:bg-gray-700 transition-colors duration-300 font-medium"
                  >
                    📝 View Meeting Minutes
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default Footer; 