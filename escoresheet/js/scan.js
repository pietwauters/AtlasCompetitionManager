'use strict';
// Reads the QR code of the pairing page with the camera, inside the app. Needed on an iPhone: its own
// camera app opens the code in Safari, which shares nothing with the app on the home screen.

// What the code says: the app's address, with the credential after the #.
function credentialFrom(text) {
  let hash;
  try { ({ hash } = new URL(text)); } catch { return null; }
  const frag = new URLSearchParams(hash.slice(1));
  const username = frag.get('u');
  const password = frag.get('p');
  return username && password ? { username, password, label: frag.get('l') } : null;
}

// Grey, with each dot the average of its surroundings. Without this, jsQR hardly reads a code in the
// grainy picture of a phone in a dim hall. (Safari has no canvas filter that could do it.)
function smooth(rgba, width, height) {
  const grey = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = (rgba[p] * 77 + rgba[p + 1] * 151 + rgba[p + 2] * 28) >> 8;
  const out = new Uint8ClampedArray(rgba.length).fill(255);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1, i = y * width + 1; x < width - 1; x++, i++) {
      const sum = grey[i - width - 1] + grey[i - width] + grey[i - width + 1] + grey[i - 1] + grey[i] + grey[i + 1]
        + grey[i + width - 1] + grey[i + width] + grey[i + width + 1];
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = sum / 9;
    }
  }
  return out;
}

const CAMERA_ERRORS = {
  NotAllowedError: 'This app may not use the camera. Allow it in the settings of this device (on an iPhone or iPad: ' +
    'Settings, Apps, Safari, Camera), or type the name and password.',
  NotFoundError: 'This device has no camera. Type the name and password instead.',
  NotReadableError: 'Another app is using the camera. Close that app and try again.',
};

function initScanUI() {
  const byId = (id) => document.getElementById(id);
  const video = byId('scan-video');
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  let stream = null;
  let attempt = 0; // closing while the camera still starts must not leave it on

  function close() {
    attempt++;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    byId('scan-overlay').hidden = true;
  }

  function fail(text) {
    close();
    byId('pair-error').textContent = text;
    byId('pair-error').hidden = false;
  }

  function look(mine) {
    if (mine !== attempt) return;
    if (video.readyState >= 2 && video.videoWidth) {
      // The square in the middle, as shown on the screen. Not made smaller than needed: the code of
      // a credential is dense.
      const side = Math.min(video.videoWidth, video.videoHeight);
      canvas.width = canvas.height = Math.min(side, 800);
      pen.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      const { data } = pen.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(smooth(data, canvas.width, canvas.height), canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
      const credential = code && credentialFrom(code.data);
      if (credential) {
        close();
        applyPairing(credential.username, credential.password, credential.label);
        return;
      }
      if (code?.data) {
        byId('scan-hint').textContent = 'This is another QR code. Use the one that the pairing page shows after assigning a credential.';
      }
    }
    setTimeout(look, 150, mine);
  }

  byId('scan-button').addEventListener('click', async () => {
    byId('pair-error').hidden = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      fail('This browser can\'t use the camera here. Type the name and password instead.');
      return;
    }
    const mine = ++attempt;
    byId('scan-hint').textContent = 'Point the camera at the QR code on the pairing page.';
    byId('scan-overlay').hidden = false;
    try {
      const started = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (mine !== attempt) { started.getTracks().forEach((track) => track.stop()); return; }
      stream = started;
      video.srcObject = stream;
      await video.play();
      look(mine);
    } catch (err) {
      console.error('[escoresheet] camera:', err.message);
      if (mine === attempt) fail(CAMERA_ERRORS[err.name] || `The camera can't be used (${err.name}). Type the name and password instead.`);
    }
  });
  byId('scan-cancel').addEventListener('click', close);
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) close(); });
}

initScanUI();
