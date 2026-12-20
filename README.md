# HealthTrack / Suivi Santé (Local-First PWA)

A 100% self-contained, bilingual (**English / Français**) Progressive Web App for tracking:
- **Weekly injections** (default Monday 17:00) with an interactive **front/back body map**, automatic **last-site rotation highlight**, and a one-tap **Calendar reminder (`.ics`)**.
- **Weight (`kg`)** with SVG trend chart (`30d` / `90d` / `All`).
- **Body measurements (`cm`)**: neck, left/right arm, chest, belly, waist, hips, left/right thigh.
- **3D Body Comparison (offline WebGL)**: high-resolution parametric 3D human body calibrated to exact cm circumferences (`Side-by-Side`, translucent `Overlay` ghost shell, and `Single` view, 360° orbit, measurement rings, live preview sliders, and automatic overtime comparison across logged dates).
- **Morning glucose (`mg/L`)** with 7-day / 30-day averages and configurable target range band.

No servers, no accounts, no external CDNs — all data stays on the device inside **IndexedDB**, with optional **AES-256-GCM** passphrase encryption and encrypted **`.json` / `.csv`** backups.

---

## English Guide

### 1. Will this HTML app stay active forever?
Yes. Because it uses only standard HTML, CSS, JavaScript, and zero external libraries or expiring APIs, the files remain usable indefinitely.

### 2. Best way to host it free (recommended for Android & iPhone)
Hosting over **HTTPS** enables full PWA install, offline Service Worker caching, persistent storage, and Web Crypto AES-256-GCM encryption:
- **GitHub Pages:** Upload this folder to a repository → Settings → Pages → Deploy from `main`.
- **Cloudflare Pages:** Connect the repo or drag-and-drop this folder.
- **Netlify Drop:** Drag-and-drop this folder at `app.netlify.com/drop`.

### 3. Install on a Phone
- **Android (Chrome):** Open the URL → tap menu **(⋮)** → **Install app** (or **Add to Home screen**).
- **iPhone (Safari):** Open the URL → tap **Share** → **Add to Home Screen**.

### 4. Security & Backups
- Go to the **Security** tab to:
  - Click **Request persistent storage** so the browser protects your data from automatic cleanup.
  - Enable **Passphrase Lock (AES-256-GCM)** to encrypt every entry on-device (PBKDF2-HMAC-SHA256, 210,000 iterations). **Note:** If you forget your passphrase, encrypted data cannot be recovered.
  - Export an **Encrypted Backup (`.json`)**, **Plain JSON**, or **CSV** regularly and save it to Google Drive or iCloud Drive.

### 5. Monday 5:00 PM Reminder
Browsers cannot fire reliable offline timers while closed. Inside **Injections** (or **Overview** / **Security**), tap **Add to Calendar (.ics)** to add a recurring **Every Monday at 17:00** alarm directly to Google Calendar or Apple Calendar.

---

## Guide Français

### 1. L’application HTML restera-t-elle active indéfiniment ?
Oui. Elle n’utilise aucune dépendance externe ni serveur pouvant expirer : uniquement du HTML, CSS et JavaScript standard.

### 2. Hébergement gratuit recommandé (Android et iPhone)
Héberger ce dossier en **HTTPS** active l’installation sur l’écran d’accueil, le mode hors ligne (Service Worker), le stockage persistant et le chiffrement **AES-256-GCM** :
- **GitHub Pages**, **Cloudflare Pages** ou **Netlify Drop** (glisser-déposer du dossier).

### 3. Installer sur téléphone
- **Android (Chrome) :** Ouvrez l’adresse → menu **(⋮)** → **Installer l’application** (ou **Ajouter à l’écran d’accueil**).
- **iPhone (Safari) :** Ouvrez l’adresse → **Partager** → **Sur l’écran d’accueil**.

### 4. Sécurité et sauvegardes
- Dans l’onglet **Sécurité** :
  - Cliquez sur **Activer la persistance** pour protéger les données du nettoyage automatique du navigateur.
  - Activez le **Verrouillage par phrase secrète (AES-256-GCM)** pour chiffrer toutes les entrées localement. **Attention :** sans la phrase secrète, les données chiffrées ne sont pas récupérables.
  - Exportez régulièrement une **sauvegarde chiffrée (`.json`)** vers Google Drive ou iCloud.

### 5. Rappel du lundi à 17h00
Les navigateurs ne déclenchent pas d’alarmes hors ligne fiables lorsqu’ils sont fermés. Cliquez sur **Ajouter au calendrier (.ics)** dans **Injections** pour créer un rappel récurrent **chaque lundi à 17h00** dans Google Agenda ou Calendrier Apple.
