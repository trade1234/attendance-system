import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { PrefsProvider, EMBED, embedDownloads } from './lib.jsx';
import App from './App.jsx';
import '@fontsource-variable/figtree';
import '@fontsource-variable/bricolage-grotesque';
// The Amharic font is loaded only when Amharic is chosen (PrefsProvider in lib.jsx).
import './styles.css';
import './dashboard.css';

// Inside the HR portal the app lives under /embed/… (see lib.jsx); its pages are the same.
embedDownloads();
createRoot(document.getElementById('root')).render(
  <React.StrictMode><PrefsProvider><BrowserRouter basename={EMBED ? '/embed' : undefined}><App /></BrowserRouter></PrefsProvider></React.StrictMode>
);
