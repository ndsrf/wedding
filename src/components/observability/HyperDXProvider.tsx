'use client';

import { useEffect } from 'react';
import HyperDX from '@hyperdx/browser';

export default function HyperDXProvider() {
  useEffect(() => {
    const apiKey = process.env.NEXT_PUBLIC_HYPERDX_API_KEY;
    if (apiKey) {
      HyperDX.init({
        apiKey,
        service: 'wedding-management-frontend',
        // Console output and request bodies include chat messages and guest data.
        consoleCapture: false,
        advancedNetworkCapture: false,
        // Session replay is on by default and would record guest lists as shown.
        maskAllInputs: true,
        maskAllText: true,
      });
    }
  }, []);

  return null;
}
