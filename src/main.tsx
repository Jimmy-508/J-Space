import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import IntroVideo from './intro/IntroVideo'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <IntroVideo />
  </StrictMode>,
)
