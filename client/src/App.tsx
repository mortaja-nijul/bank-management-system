import { AlertTriangle, ArrowRightLeft, Banknote, Bell, ClipboardList, CreditCard, FileSearch, Gauge, HandCoins, House, IdCard, Languages, LifeBuoy, LogOut, Moon, PauseCircle, PiggyBank, ReceiptText, Scale, ScrollText, Search, ShieldAlert, ShieldCheck, Sun, UserCog, Users, Wallet, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { api, session, useLoad } from './api';
import { Mark } from './Mark';
import { Alerts } from './pages/Alerts';
import { AllCards, CardApplications, CardDisputes, DebitRequests } from './pages/CardOffice';
import { Cards } from './pages/Cards';
import { ChequeDesk, Cheques } from './pages/Cheques';
import { Complaints } from './pages/Complaints';
import { AccountPage, Home } from './pages/CustomerHome';
import { CustomerLoans } from './pages/CustomerLoans';
import { Pay } from './pages/Pay';
import { Profile } from './pages/Profile';
import { Savings } from './pages/Savings';
import { Security } from './pages/Security';
import { Transfer } from './pages/Transfer';
import { Login } from './pages/Login';
import { AccountList, AuditLog, FindAccount, LedgerCheck, Overview, StaffLoans } from './pages/StaffShared';
import { CashDesk } from './pages/Teller';
import { Approvals, Drawers } from './pages/Manager';
import { HeldTransfers, LockedAndLogins, Services } from './pages/Risk';
import { CustomerSearch, StaffLogins } from './pages/PeoplePages';
import { useText } from './text';
import { useToast } from './ui';

export type User = { id: number; full_name: string; email: string; role: string; is_demo: boolean; digital_locked: boolean; has_pin: boolean };
type Item = { path: string; label: string; icon: LucideIcon; page: ReactNode };

/** The menu of each role. This decides what people see; the server decides what they may do. */
const menus: Record<string, Item[]> = {
  customer: [
    { path: '/', label: 'Home', icon: House, page: <Home /> },
    { path: '/transfer', label: 'Send money', icon: ArrowRightLeft, page: <Transfer /> },
    { path: '/pay', label: 'Pay', icon: ReceiptText, page: <Pay /> },
    { path: '/savings', label: 'Savings', icon: PiggyBank, page: <Savings /> },
    { path: '/cards', label: 'Cards', icon: CreditCard, page: <Cards /> },
    { path: '/loans', label: 'Loans', icon: HandCoins, page: <CustomerLoans /> },
    { path: '/cheques', label: 'Cheques', icon: ScrollText, page: <Cheques /> },
    { path: '/profile', label: 'My profile', icon: IdCard, page: <Profile /> },
    { path: '/complaints', label: 'Complaints', icon: LifeBuoy, page: <Complaints /> },
    { path: '/security', label: 'Security', icon: ShieldCheck, page: <Security /> },
  ],
  teller: [
    { path: '/', label: 'Cash desk', icon: Banknote, page: <CashDesk /> },
    { path: '/cheques', label: 'Cheques', icon: ScrollText, page: <ChequeDesk /> },
    { path: '/find', label: 'Find account', icon: Search, page: <FindAccount /> },
  ],
  manager: [
    { path: '/', label: 'Overview', icon: Gauge, page: <Overview /> },
    { path: '/approvals', label: 'Approvals', icon: ClipboardList, page: <Approvals /> },
    { path: '/accounts', label: 'Accounts', icon: Wallet, page: <AccountList /> },
    { path: '/cards', label: 'All cards', icon: CreditCard, page: <AllCards /> },
    { path: '/drawers', label: 'Cash drawers', icon: Banknote, page: <Drawers /> },
    { path: '/complaints', label: 'Late complaints', icon: AlertTriangle, page: <Complaints /> },
  ],
  card_officer: [
    { path: '/', label: 'Applications', icon: ClipboardList, page: <CardApplications /> },
    { path: '/debit', label: 'Debit cards', icon: Wallet, page: <DebitRequests /> },
    { path: '/disputes', label: 'Wrong charges', icon: ReceiptText, page: <CardDisputes /> },
    { path: '/cards', label: 'All cards', icon: CreditCard, page: <AllCards /> },
  ],
  loan_officer: [{ path: '/', label: 'Applications', icon: HandCoins, page: <StaffLoans /> }],
  support: [
    { path: '/', label: 'Complaints', icon: LifeBuoy, page: <Complaints /> },
    { path: '/customers', label: 'Customers', icon: Users, page: <CustomerSearch /> },
  ],
  risk_officer: [
    { path: '/', label: 'Safety checks', icon: ShieldAlert, page: <HeldTransfers /> },
    { path: '/customers', label: 'Locks and logins', icon: Users, page: <LockedAndLogins /> },
    { path: '/services', label: 'Services', icon: PauseCircle, page: <Services /> },
    { path: '/find', label: 'Find account', icon: Search, page: <FindAccount /> },
  ],
  auditor: [
    { path: '/', label: 'Ledger check', icon: Scale, page: <LedgerCheck /> },
    { path: '/audit', label: 'Audit log', icon: FileSearch, page: <AuditLog /> },
    { path: '/accounts', label: 'Accounts', icon: Wallet, page: <AccountList /> },
    { path: '/loans', label: 'Loans', icon: HandCoins, page: <StaffLoans /> },
    { path: '/cards', label: 'All cards', icon: CreditCard, page: <AllCards /> },
    { path: '/reports', label: 'Reports', icon: Gauge, page: <Overview /> },
  ],
  admin: [
    { path: '/', label: 'Staff logins', icon: UserCog, page: <StaffLogins /> },
    { path: '/audit', label: 'Audit log', icon: FileSearch, page: <AuditLog /> },
  ],
};

const Me = createContext<{ user: User; refresh: () => Promise<void> }>(null!);
export const useMe = () => useContext(Me);

const roundButton = 'relative grid size-10 place-items-center rounded-xl text-muted hover:bg-tint hover:text-main-text';
export function LookSwitches() {
  const { t, language, setLanguage, theme, setTheme } = useText();
  return (
    <>
      <button type="button" onClick={() => setLanguage(language === 'en' ? 'bn' : 'en')} className="inline-flex h-10 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-muted hover:bg-tint hover:text-main-text" lang={language === 'en' ? 'bn' : 'en'}>
        <Languages size={18} aria-hidden />{language === 'en' ? 'বাংলা' : 'English'}
      </button>
      <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} className={roundButton} aria-label={theme === 'dark' ? t('Use light colours') : t('Use dark colours')}>
        {theme === 'dark' ? <Sun size={19} aria-hidden /> : <Moon size={19} aria-hidden />}
      </button>
    </>
  );
}

function Shell({ user }: { user: User }) {
  const { t, status, digits } = useText();
  const go = useNavigate();
  const toast = useToast();
  const menu = menus[user.role];
  const alerts = useLoad<{ is_read: boolean }[]>('/notifications');
  useEffect(() => { const timer = setInterval(alerts.reload, 20_000); return () => clearInterval(timer); }, [alerts.reload]);
  const unread = alerts.data?.filter((a) => !a.is_read).length ?? 0;
  async function logOut() { toast(''); try { await api.post('/auth/logout'); } finally { go('/'); session.ended(); } }

  return (
    <div className="min-h-screen md:flex">
      {/* A side menu on a computer or tablet, and a bar at the bottom on a phone. */}
      <aside className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:flex md:h-screen md:w-28 md:shrink-0 md:flex-col md:items-center md:gap-1 md:overflow-y-auto md:border-r md:border-t-0 md:px-2 md:py-4">
        <span className="mb-4 hidden md:block"><Mark size={46} /></span>
        <nav aria-label={t('Main menu')} className="flex w-full gap-1 overflow-x-auto p-1.5 md:flex-col md:p-0">
          {menu.map(({ path, label, icon: Icon }) => (
            <NavLink key={path} to={path} end className={({ isActive }) => `flex min-w-14 flex-1 flex-col items-center gap-1 rounded-2xl px-1 py-2 md:min-w-0 md:flex-none md:py-2.5 text-center text-[11px] font-semibold leading-tight transition md:text-xs ${isActive ? 'bg-main text-on-main' : 'text-muted hover:bg-tint hover:text-main-text'}`}>
              <Icon size={21} aria-hidden />{t(label)}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1 pb-24 md:pb-0">
        <div className="flex items-center gap-1 border-b border-line bg-card px-3 py-2.5 md:px-6">
          <span className="mr-2 shrink-0 md:hidden"><Mark size={36} /></span>
          <div className="mr-auto min-w-0 leading-tight xl:leading-relaxed">
            <span className="mr-2.5 hidden font-semibold md:inline">{t('Bank of North Bengal')}</span>
            <span title={t('Demo project. All people, accounts and money are made up.')} className="inline-block rounded-full bg-tint px-2.5 py-0.5 text-xs font-semibold text-main-text">{t('Demo')}</span>
          </div>
          <LookSwitches />
          <NavLink to="/alerts" onClick={() => setTimeout(alerts.reload, 600)} className={roundButton} aria-label={t('Alerts, {n} new', { n: digits(unread) })}>
            <Bell size={19} aria-hidden />
            {unread > 0 && <span className="absolute right-0.5 top-0.5 grid min-w-[18px] place-items-center rounded-full bg-[#b3261e] px-1 text-[11px] font-semibold leading-[18px] text-white">{digits(unread)}</span>}
          </NavLink>
          <div className="mx-3 hidden text-right leading-tight sm:block"><div className="text-sm font-semibold">{user.full_name}</div><div className="text-xs text-muted">{status(user.role)}</div></div>
          <button type="button" onClick={logOut} className={roundButton} aria-label={t('Log out')}><LogOut size={19} aria-hidden /></button>
        </div>
        <main className="mx-auto max-w-6xl p-4 lg:p-6">
          <Routes>
            {menu.map((item) => <Route key={item.path} path={item.path} element={item.page} />)}
            <Route path="/alerts" element={<Alerts />} />
            {user.role === 'customer' && <Route path="/accounts/:id" element={<AccountPage />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export function App() {
  const { t } = useText();
  const [user, setUser] = useState<User | null>();
  const refresh = () => api.get<User>('/auth/me').then(setUser, () => setUser(null));
  useEffect(() => { session.ended = () => setUser(null); void refresh(); }, []);
  if (user === undefined) return <p className="grid min-h-screen place-items-center text-muted">{t('Loading…')}</p>;
  if (!user) return <Login onLogin={refresh} />;
  return <Me value={{ user, refresh }}><Shell key={user.id} user={user} /></Me>;
}
