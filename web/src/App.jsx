import { useEffect, useState } from 'react';
import { S } from './strings.js';
import Orders from './pages/Orders.jsx';
import Pack from './pages/Pack.jsx';
import History from './pages/History.jsx';
import Update from './pages/Update.jsx';
import Barcodes from './pages/Barcodes.jsx';
import { PurchaseOrderList, PurchaseOrderDetail } from './pages/PurchaseOrders.jsx';
import { BinList, BinDetail } from './pages/Bins.jsx';
import { StocktakeList, StocktakeDetail } from './pages/Stocktakes.jsx';

const route = () => window.location.hash.replace(/^#/, '') || '/orders';

const NAV = [
  ['orders', S.navOrders], ['update', S.navUpdate], ['po', S.navPo], ['bins', S.navBins],
  ['stocktakes', S.navStocktakes], ['barcodes', S.navBarcodes], ['history', S.navHistory],
];

export default function App() {
  const [path, setPath] = useState(route);
  useEffect(() => {
    const on = () => setPath(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const [pathname, query] = path.split('?');
  const [, section = 'orders', id] = pathname.split('/');
  const pages = {
    orders: id ? <Pack key={path} id={id} scan={new URLSearchParams(query).get('scan')} /> : <Orders />,
    update: <Update />,
    po: id ? <PurchaseOrderDetail key={id} id={id} /> : <PurchaseOrderList />,
    bins: id ? <BinDetail key={id} id={id} /> : <BinList />,
    stocktakes: id ? <StocktakeDetail key={id} id={id} /> : <StocktakeList />,
    barcodes: <Barcodes />,
    history: <History />,
  };
  const current = pages[section] ? section : 'orders';

  return (
    <div className="shell">
      <nav className="topbar" aria-label="Main">
        <span className="brand">{S.appName}</span>
        {NAV.map(([key, label]) => (
          <a key={key} href={`#/${key}`} aria-current={current === key ? 'page' : undefined}>{label}</a>
        ))}
      </nav>
      <main className="content">{pages[current]}</main>
    </div>
  );
}
