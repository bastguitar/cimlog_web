import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import FiletErreur from './components/FiletErreur.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <FiletErreur>
      <App />
    </FiletErreur>
  </StrictMode>,
)
