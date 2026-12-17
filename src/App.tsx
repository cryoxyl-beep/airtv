import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import Landing from './pages/Landing';
import MaintenanceScreen from './components/MaintenanceScreen';
import { AuthProvider } from './contexts/AuthContext';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="*" element={<MaintenanceScreen />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

