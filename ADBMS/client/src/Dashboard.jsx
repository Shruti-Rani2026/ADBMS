import { useEffect, useState } from 'react';
import { api } from './api';
import { Track } from './icons';

const STATES = ['Ready', 'Started', 'Travelling', 'Returning'];
const NAV = [['home', 'Live rides'], ['ticket', 'Ticket'], ['time', 'Timetable'], ['pass', 'My pass']];
const hm = v => String(v || '').slice(11, 16) || '—';

export default function Dashboard({ user, onLogout }) {
  const [tab, setTab] = useState('home');
  const [buses, setBuses] = useState([]);
  const [sched, setSched] = useState([]);
  const [reg, setReg] = useState(null);
  const [trips, setTrips] = useState([]);
  const [admin, setAdmin] = useState(null);
  const [amount, setAmount] = useState(1500);
  const [toast, setToast] = useState('');

  const flash = m => { setToast(m); setTimeout(() => setToast(''), 4000); };
  const run = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message); } };

  const load = run(async () => {
    setBuses(await api.get('/buses'));
    setSched(await api.get('/schedules'));
    setReg(await api.get(`/students/${user.id}/registration`));
    setTrips(await api.get(`/students/${user.id}/boardings`));
    if (user.isAdmin) setAdmin(await api.get('/admin/overview'));
  });

  useEffect(() => {
    load();
    const t = setInterval(() => api.get('/buses').then(setBuses).catch(() => {}), 8000);
    return () => clearInterval(t);
  }, []);

  const pay = run(async e => {
    e.preventDefault();
    const r = await api.post('/registrations', { studentId: user.id, amount: Number(amount) });
    flash(r.status === 'Registered' ? 'Bus pass active. Welcome aboard.' : 'Enter an amount above 0. Your request is saved as Pending.');
    await load();
  });
  const board = run(async id => {
    await api.post('/boardings', { studentId: user.id, busId: id });
    await load();
    flash('Ticket generated. Safe travels!');
    setTab('ticket');
  });
  const setState = run(async (id, state) => {
    await api.put(`/buses/${id}/status`, { state });
    await load();
  });

  const active = reg?.status === 'Registered';
  const boarded = !!reg?.today;
  const hhmm = new Date().toTimeString().slice(0, 5);
  const next = sched.find(s => s.departs >= hhmm);
  const tabs = user.isAdmin ? [...NAV, ['admin', 'Control room']] : NAV;

  return (
    <div className="shell">
      <nav className="rail">
        <div className="logo display">CampusRide</div>
        {tabs.map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
        <button className="out" onClick={onLogout}>Log out</button>
      </nav>

      <main className="main">
        {tab === 'home' && (
          <>
            <section className="hero">
              <span className={'pill' + (active ? ' ok' : '')}>{active ? 'Bus pass active' : 'No bus pass yet'}</span>
              <h2>Hi {user.name.split(' ')[0]}, {next ? `the next bus leaves at ${next.departs}.` : 'the last bus has left for today.'}</h2>
              <Track state={buses[0]?.state} />
              <div className="stations"><span>Central Campus</span><span>Airport Campus</span></div>
              {buses[0] && <p className="muted">{buses[0].bus_no} is {buses[0].state.toLowerCase()}.</p>}
            </section>
            <section className="panel">
              <h3>Buses right now</h3>
              {buses.map(b => (
                <div className="bus-row" key={b.bus_id}>
                  <div className="row"><strong>{b.bus_no}</strong><span className="pill">{b.state}</span></div>
                  <Track state={b.state} />
                  <div className="row">
                    <span className="muted">Driver {b.driver || 'not assigned'}, {b.occupancy} of {b.capacity} seats taken today</span>
                    <button className="btn alt" disabled={!active || boarded} onClick={() => board(b.bus_id)}>
                      {boarded ? 'Boarded today' : 'Board this bus'}
                    </button>
                  </div>
                  <div className="meter"><i style={{ width: Math.min(100, (b.occupancy / b.capacity) * 100) + '%' }} /></div>
                </div>
              ))}
            </section>
          </>
        )}

        {tab === 'ticket' && (
          <section className="panel">
            <h3>Your ticket</h3>
            {reg?.today ? (
              <div className="ticket">
                <div className="row">
                  <strong className="display ticket-bus">{reg.today.bus_no}</strong>
                  <span className="pill ok">Valid today</span>
                </div>
                <div className="ticket-grid">
                  <div>
                    <span className="muted">Bus start time</span>
                    <div className="big">{reg.today.departs || '—'}</div>
                  </div>
                  <div>
                    <span className="muted">Your reaching time</span>
                    <div className="big">{hm(reg.today.boarded_at)}</div>
                  </div>
                </div>
                <p className="muted">
                  Bus number {reg.today.bus_no}. Scheduled arrival {reg.today.arrives || '—'}.
                  Show this ticket while boarding. One bus per student per day.
                </p>
              </div>
            ) : (
              <p className="muted">No ticket yet. Board a bus from Live rides and your ticket will appear here.</p>
            )}
          </section>
        )}

        {tab === 'time' && (
          <section className="panel">
            <h3>Today's timetable</h3>
            <table>
              <thead><tr><th>Leaves</th><th>Arrives</th><th>Direction</th><th>Bus</th></tr></thead>
              <tbody>
                {sched.map(s => (
                  <tr key={s.schedule_id}><td>{s.departs}</td><td>{s.arrives}</td><td>{s.leg}</td><td>{s.bus_no}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {tab === 'pass' && (
          <section className="grid">
            <div className="panel">
              {active ? (
                <>
                  <h3>Your pass is active</h3>
                  <p className="muted">Registered on {String(reg.registered_on).slice(0, 10)}. Board any bus that has a free seat.</p>
                </>
              ) : (
                <form className="form" onSubmit={pay}>
                  <h3>Get your bus pass</h3>
                  <p className="muted">Pay the semester fee to register. In this demo any amount above 0 activates the pass.</p>
                  <label className="field">Amount in rupees
                    <input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
                  </label>
                  <button className="btn">Pay and register</button>
                </form>
              )}
            </div>
            <div className="panel">
              <h3>Your rides</h3>
              {trips.length ? (
                <table>
                  <tbody>{trips.map((t, i) => <tr key={i}><td>{t.boarded_at}</td><td>{t.bus_no}</td></tr>)}</tbody>
                </table>
              ) : <p className="muted">No rides yet. Board a bus from Live rides.</p>}
            </div>
          </section>
        )}

        {tab === 'admin' && admin && (
          <>
            <section className="grid">
              {[['Students', admin.stats.students], ['Passes active', admin.stats.registered],
                ['Fees collected', '₹' + admin.stats.revenue], ['Boardings today', admin.stats.boardings_today]].map(([l, v]) => (
                <div className="panel" key={l}><div className="big">{v}</div><span className="muted">{l}</span></div>
              ))}
            </section>
            <section className="panel">
              <h3>Update bus status</h3>
              {buses.map(b => (
                <div className="bus-row row" key={b.bus_id}>
                  <strong>{b.bus_no}</strong>
                  <select value={b.state} onChange={e => setState(b.bus_id, e.target.value)}>
                    {STATES.map(s => <option key={s}>{s}</option>)}
                  </select>
                </div>
              ))}
            </section>
            <section className="grid">
              <div className="panel">
                <h3>Students without a pass</h3>
                <table><tbody>{admin.unregistered.map(s => (
                  <tr key={s.student_id}><td>{s.full_name}</td><td>{s.roll_number}</td><td>{s.department}</td></tr>
                ))}</tbody></table>
              </div>
              <div className="panel">
                <h3>Most used buses</h3>
                <table><tbody>{admin.usage.map(u => (
                  <tr key={u.bus_no}><td>{u.bus_no}</td><td>{u.trips} rides</td></tr>
                ))}</tbody></table>
              </div>
            </section>
          </>
        )}
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
