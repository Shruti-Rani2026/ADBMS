import { useEffect, useState } from 'react';
import { api } from './api';

const STATES = ['Ready', 'Started', 'Travelling', 'Returning'];
const LEGS = ['Central to Airport', 'Airport to Central'];

export default function Admin({ user, onLogout }) {
  const [tab, setTab] = useState('buses');
  const [buses, setBuses] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [passHolders, setPassHolders] = useState([]);
  const [driverForm, setDriverForm] = useState({ full_name: '', license_no: '', phone: '' });
  const [edit, setEdit] = useState(null);
  const [view, setView] = useState(null);
  const [riders, setRiders] = useState([]);
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState('');

  const flash = m => { setToast(m); setTimeout(() => setToast(''), 4000); };
  const run = fn => async (...a) => { try { await fn(...a); } catch (e) { flash(e.message); } };

  const load = run(async () => {
    const [b, d, r, s] = await Promise.all([
      api.get('/admin/buses'),
      api.get('/admin/drivers'),
      api.get('/admin/routes'),
      api.get('/admin/schedules')
    ]);
    setBuses(b); setDrivers(d); setRoutes(r); setSchedules(s);
  });

  const loadPassHolders = run(async () => {
    setPassHolders((await api.get('/admin/students?filter=active&size=200')).rows);
  });

  useEffect(() => { load(); loadPassHolders(); }, []);

  const startEdit = bus => setEdit({
    bus_id: bus.bus_id,
    bus_no: bus.bus_no,
    capacity: bus.capacity,
    route_id: bus.route_id || '',
    state: bus.state,
    driver_id: bus.driver_id || '',
    driver_name: bus.driver || '',
    driver_phone: bus.driver_phone || '',
    times: schedules.filter(s => s.bus_id === bus.bus_id).map(s => ({
      schedule_id: s.schedule_id, leg: s.leg, departs: s.departs_hm, arrives: s.arrives_hm
    }))
  });

  const onDriverChange = e => {
    const id = e.target.value;
    const d = drivers.find(x => x.driver_id === Number(id));
    setEdit({ ...edit, driver_id: id, driver_name: d ? d.full_name : '', driver_phone: d ? (d.phone || '') : '' });
  };
  const setTime = (i, k, v) => setEdit(e => ({
    ...e, times: e.times.map((t, j) => (j === i ? { ...t, [k]: v } : t))
  }));
  const addTime = () => setEdit(e => ({
    ...e, times: [...e.times, { schedule_id: null, leg: LEGS[0], departs: '', arrives: '' }]
  }));
  const removeTime = async i => {
    const row = edit.times[i];
    if (row.schedule_id) {
      try { await api.del('/admin/schedules/' + row.schedule_id); }
      catch (e) { return flash(e.message); }
    }
    setEdit(e => ({ ...e, times: e.times.filter((_, j) => j !== i) }));
  };

  const save = run(async () => {
    const id = edit.bus_id;
    await api.put('/admin/buses/' + id, {
      bus_no: edit.bus_no, capacity: Number(edit.capacity),
      route_id: edit.route_id || null, state: edit.state, driver_id: edit.driver_id || null
    });
    if (edit.driver_id) {
      const orig = drivers.find(d => d.driver_id === Number(edit.driver_id));
      if (orig && (orig.full_name !== edit.driver_name || String(orig.phone || '') !== String(edit.driver_phone || ''))) {
        await api.put('/admin/drivers/' + edit.driver_id, {
          full_name: edit.driver_name, license_no: orig.license_no, phone: edit.driver_phone
        });
      }
    }
    for (const t of edit.times) {
      if (!t.departs || !t.arrives) continue;
      if (t.schedule_id) {
        const orig = schedules.find(s => s.schedule_id === t.schedule_id);
        if (orig && (orig.departs_hm !== t.departs || orig.arrives_hm !== t.arrives || orig.leg !== t.leg))
          await api.put('/admin/schedules/' + t.schedule_id, { bus_id: id, leg: t.leg, departs: t.departs, arrives: t.arrives });
      } else {
        await api.post('/admin/schedules', { bus_id: id, leg: t.leg, departs: t.departs, arrives: t.arrives });
      }
    }
    setEdit(null);
    flash('Bus details updated.');
    await load();
  });

  const deleteBus = run(async id => {
    if (!confirm('Delete this bus permanently?')) return;
    await api.del('/admin/buses/' + id);
    setEdit(null);
    flash('Bus deleted.');
    await load();
  });

  const cancelBus = run(async bus => {
    if (!confirm(`Cancel ${bus.bus_no}? Its scheduled times will be removed and the bus set to Ready.`)) return;
    const r = await api.post('/admin/buses/' + bus.bus_id + '/cancel');
    flash(`${bus.bus_no} cancelled (${r.cancelled} scheduled leg(s) removed).`);
    await load();
  });

  const addDriver = run(async e => {
    e.preventDefault();
    await api.post('/admin/drivers', driverForm);
    setDriverForm({ full_name: '', license_no: '', phone: '' });
    flash('Driver added.');
    await load();
  });

  const removeDriver = run(async d => {
    if (!confirm(`Remove driver ${d.full_name}?`)) return;
    await api.del('/admin/drivers/' + d.driver_id);
    flash('Driver removed.');
    await load();
  });

  const viewRiders = run(async bus => {
    setView(bus);
    setRiders([]);
    setRiders((await api.get('/admin/boardings?bus_id=' + bus.bus_id + '&size=200')).rows);
  });

  const shown = passHolders.filter(s =>
    !search || [s.full_name, s.roll_number, s.email].some(v => String(v || '').toLowerCase().includes(search.toLowerCase())));

  return (
    <div className="shell">
      <nav className="rail">
        <div className="logo display">CampusRide</div>
        <div className="admin-tag">Admin console</div>
        {[['buses', 'Buses & timings'], ['drivers', 'Drivers'], ['students', 'Students']].map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
        <span className="who">{user.name}</span>
        <button className="out" onClick={onLogout}>Log out</button>
      </nav>

      <main className="main">
        {tab === 'buses' && (
          <>
            <section className="grid">
              {[['Buses', buses.length], ['Drivers', drivers.length], ['Scheduled legs', schedules.length],
                ['Ready now', buses.filter(b => b.state === 'Ready').length]].map(([l, v]) => (
                <div className="panel" key={l}><div className="big">{v}</div><span className="muted">{l}</span></div>
              ))}
            </section>
            <section className="panel">
              <div className="row">
                <h3>Bus details</h3>
                <span className="muted">Edit driver, bus number and timings</span>
              </div>
              <table>
                <thead>
                  <tr><th>Bus number</th><th>Driver</th><th>Phone</th><th>Bus time</th><th>State</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {buses.map(b => {
                    const times = schedules.filter(s => s.bus_id === b.bus_id);
                    return (
                      <tr key={b.bus_id}>
                        <td><strong>{b.bus_no}</strong><div className="muted">{b.capacity} seats{b.route ? ' · ' + b.route : ''}</div></td>
                        <td>{b.driver || <span className="muted">Not assigned</span>}</td>
                        <td>{b.driver_phone || '—'}</td>
                        <td>{times.length
                          ? times.map(s => <div key={s.schedule_id} className="muted">{s.departs_hm}–{s.arrives_hm} · {s.leg}</div>)
                          : <span className="muted">No times scheduled</span>}</td>
                        <td><span className="pill">{b.state}</span></td>
                        <td className="acts">
                          <button className="btn ghost" onClick={() => startEdit(b)}>Edit</button>
                          <button className="btn ghost" onClick={() => viewRiders(b)}>Students</button>
                          <button className="btn ghost danger" onClick={() => cancelBus(b)}>Cancel</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          </>
        )}

        {tab === 'drivers' && (
          <>
            <section className="panel">
              <h3>Add a driver</h3>
              <form className="form inline" onSubmit={addDriver}>
                <label className="field">Full name
                  <input value={driverForm.full_name} required
                    onChange={e => setDriverForm({ ...driverForm, full_name: e.target.value })} />
                </label>
                <label className="field">Licence number
                  <input value={driverForm.license_no} required
                    onChange={e => setDriverForm({ ...driverForm, license_no: e.target.value })} />
                </label>
                <label className="field">Phone
                  <input value={driverForm.phone}
                    onChange={e => setDriverForm({ ...driverForm, phone: e.target.value })} />
                </label>
                <button className="btn">Add driver</button>
              </form>
            </section>
            <section className="panel">
              <h3>Drivers ({drivers.length})</h3>
              <table>
                <thead><tr><th>Name</th><th>Licence no</th><th>Phone</th><th>Assigned buses</th><th></th></tr></thead>
                <tbody>
                  {drivers.map(d => (
                    <tr key={d.driver_id}>
                      <td>{d.full_name}</td>
                      <td>{d.license_no}</td>
                      <td>{d.phone || '—'}</td>
                      <td>{d.buses || <span className="muted">Unassigned</span>}</td>
                      <td><button className="btn ghost danger" onClick={() => removeDriver(d)}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}

        {tab === 'students' && (
          <section className="panel">
            <div className="row">
              <h3>Students with an active bus pass</h3>
              <input className="search" placeholder="Search name, roll or email" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            {shown.length ? (
              <table>
                <thead><tr><th>Name</th><th>Roll no</th><th>Department</th><th>Email</th><th>Rides</th></tr></thead>
                <tbody>
                  {shown.map(s => (
                    <tr key={s.student_id}>
                      <td>{s.full_name}</td><td>{s.roll_number}</td>
                      <td>{s.department || '—'}</td><td>{s.email}</td><td>{s.rides}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted">No enrolled students match.</p>}
          </section>
        )}
      </main>

      {edit && (
        <div className="modal-backdrop" onClick={() => setEdit(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="row">
              <h3>Edit {edit.bus_no}</h3>
              <button className="btn ghost" onClick={() => setEdit(null)}>Close</button>
            </div>
            <div className="grid two">
              <label className="field">Bus number
                <input value={edit.bus_no} onChange={e => setEdit({ ...edit, bus_no: e.target.value })} />
              </label>
              <label className="field">Capacity
                <input type="number" min="1" value={edit.capacity} onChange={e => setEdit({ ...edit, capacity: e.target.value })} />
              </label>
              <label className="field">Route
                <select value={edit.route_id} onChange={e => setEdit({ ...edit, route_id: e.target.value })}>
                  <option value="">No route</option>
                  {routes.map(r => <option key={r.route_id} value={r.route_id}>{r.origin} to {r.destination}</option>)}
                </select>
              </label>
              <label className="field">State
                <select value={edit.state} onChange={e => setEdit({ ...edit, state: e.target.value })}>
                  {STATES.map(s => <option key={s}>{s}</option>)}
                </select>
              </label>
              <label className="field">Driver
                <select value={edit.driver_id} onChange={onDriverChange}>
                  <option value="">No driver</option>
                  {drivers.map(d => <option key={d.driver_id} value={d.driver_id}>{d.full_name}</option>)}
                </select>
              </label>
              <label className="field">Driver name
                <input value={edit.driver_name} disabled={!edit.driver_id}
                  onChange={e => setEdit({ ...edit, driver_name: e.target.value })} />
              </label>
              <label className="field">Driver phone
                <input value={edit.driver_phone} disabled={!edit.driver_id}
                  onChange={e => setEdit({ ...edit, driver_phone: e.target.value })} />
              </label>
            </div>

            <div className="row"><h4>Bus time</h4><span className="muted">Departure and arrival for each trip</span></div>
            {edit.times.map((t, i) => (
              <div className="time-row" key={i}>
                <select value={t.leg} onChange={e => setTime(i, 'leg', e.target.value)}>
                  {LEGS.map(l => <option key={l}>{l}</option>)}
                </select>
                <input type="time" value={t.departs} onChange={e => setTime(i, 'departs', e.target.value)} />
                <input type="time" value={t.arrives} onChange={e => setTime(i, 'arrives', e.target.value)} />
                <button className="btn ghost danger" onClick={() => removeTime(i)}>Remove</button>
              </div>
            ))}
            <button className="btn ghost" onClick={addTime}>+ Add time</button>

            <div className="row modal-actions">
              <button className="btn ghost danger" onClick={() => deleteBus(edit.bus_id)}>Delete bus</button>
              <button className="btn" onClick={save}>Save changes</button>
            </div>
          </div>
        </div>
      )}

      {view && (
        <div className="modal-backdrop" onClick={() => setView(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="row">
              <h3>Students on {view.bus_no}</h3>
              <button className="btn ghost" onClick={() => setView(null)}>Close</button>
            </div>
            {riders.length ? (
              <table>
                <thead><tr><th>Name</th><th>Roll no</th><th>Department</th><th>Boarded at</th></tr></thead>
                <tbody>
                  {riders.map(r => (
                    <tr key={r.boarding_id}>
                      <td>{r.full_name}</td><td>{r.roll_number}</td>
                      <td>{r.department || '—'}</td><td>{r.boarded_at}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted">No students have boarded this bus yet.</p>}
          </div>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
