import { useEffect } from 'react';
import { BusIcon } from './icons';

// Photo loaded from the internet. Swap this URL for any image you like.
const PHOTO = 'https://images.unsplash.com/photo-1570125909232-eb263c188f7e?auto=format&fit=crop&w=1800&q=70';

export default function Splash({ onDone }) {
  useEffect(() => {
    const t = setTimeout(onDone, 5000); // splash screen lasts 5 seconds
    return () => clearTimeout(t);
  }, []);

  return (
    <div className="splash">
      <img src={PHOTO} alt="" onError={e => { e.currentTarget.style.display = 'none'; }} />
      <h1>Central to Airport, on time.</h1>
      <p>CampusRide is the university shuttle for first-year students. Register once, then board any bus with a free seat.</p>
      <div className="track">
        <i className="st a" />
        <i className="st b" />
        <span className="rider drive"><BusIcon /></span>
      </div>
    </div>
  );
}
