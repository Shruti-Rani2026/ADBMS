const POS = { Ready: 4, Started: 14, Travelling: 56, Returning: 90 };

export const BusIcon = () => (
  <svg viewBox="0 0 44 40" width="44" height="40" aria-hidden="true">
    <rect x="2" y="6" width="40" height="24" rx="7" fill="#FF6B3D" />
    <rect x="7" y="11" width="9" height="9" rx="2" fill="#fff" />
    <rect x="18" y="11" width="9" height="9" rx="2" fill="#fff" />
    <rect x="29" y="11" width="9" height="9" rx="2" fill="#fff" />
    <rect x="2" y="23" width="40" height="3" fill="#0F1F45" opacity=".25" />
    <circle cx="12" cy="31" r="5" fill="#0F1F45" />
    <circle cx="32" cy="31" r="5" fill="#0F1F45" />
    <circle cx="12" cy="31" r="2" fill="#fff" />
    <circle cx="32" cy="31" r="2" fill="#fff" />
  </svg>
);

// A route line between the two campuses. The bus position follows the bus state from the database.
export const Track = ({ state }) => {
  const p = POS[state] ?? POS.Ready;
  return (
    <div className="track">
      <i className="st a" />
      <i className="st b" />
      <span
        className={'rider' + (state === 'Returning' ? ' back' : '')}
        style={{ left: p + '%', transform: `translateX(-${p}%)` }}
      >
        <BusIcon />
      </span>
    </div>
  );
};
