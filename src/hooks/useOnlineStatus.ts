import { useEffect, useState } from 'react';
import { connectivityManager, ConnectivitySnapshot } from '../services/connectivityManager';

export function useConnectivity(): ConnectivitySnapshot {
  const [snapshot, setSnapshot] = useState<ConnectivitySnapshot>(() =>
    connectivityManager.getSnapshot()
  );

  useEffect(() => {
    setSnapshot(connectivityManager.getSnapshot());
    return connectivityManager.subscribe(next => {
      setSnapshot(next);
    });
  }, []);

  return snapshot;
}

export function useOnlineStatus(): boolean {
  const { isOnline } = useConnectivity();
  return isOnline;
}
