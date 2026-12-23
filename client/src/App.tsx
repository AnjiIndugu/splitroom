import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom'
import ErrorBoundary from './components/ErrorBoundary'
import LandingPage from './features/landing/LandingPage'
import RoomWorkspace from './features/room/RoomWorkspace'

function RoomRoute() {
  const { roomCode = '' } = useParams()
  return <RoomWorkspace key={roomCode} />
}

function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/room/:roomCode" element={<RoomRoute />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  )
}

export default App
