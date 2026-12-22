// Server-renders the App once so tests can check the first frame it paints.
import { renderToStaticMarkup } from 'react-dom/server'
import App from '../index.jsx'

export function renderApp(props) {
  return renderToStaticMarkup(<App {...props} />)
}
