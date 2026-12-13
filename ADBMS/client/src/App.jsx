import { useState } from 'react';
import Splash from './Splash';
import Auth from './Auth';
import AdminAuth from './AdminAuth';
import Dashboard from './Dashboard';
import Admin from './Admin';

export default function App() {
  const [splash, setSplash] = useState(true);
  const [portal, setPortal] = useState(false);
  const [user, setUser] = useState(() => JSON.parse(sessionStorage.getItem('user') || 'null'));

  const signIn = u => {
    if (u) sessionStorage.setItem('user', JSON.stringify(u));
    else sessionStorage.removeItem('user');
    setUser(u);
  };

  if (splash) return <Splash onDone={() => setSplash(false)} />;
  if (user) return user.isAdmin
    ? <Admin user={user} onLogout={() => signIn(null)} />
    : <Dashboard user={user} onLogout={() => signIn(null)} />;
  return portal
    ? <AdminAuth onLogin={signIn} onBack={() => setPortal(false)} />
    : <Auth onLogin={signIn} onAdminPortal={() => setPortal(true)} />;
}
