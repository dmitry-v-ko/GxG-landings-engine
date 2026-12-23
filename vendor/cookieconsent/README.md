# CookieConsent 3.3.1

Unmodified files of [orestbida/cookieconsent](https://github.com/orestbida/cookieconsent) (MIT, see `LICENSE`),
taken from npm `vanilla-cookieconsent@3.3.1` (`dist/cookieconsent.umd.js`, `dist/cookieconsent.css`, `LICENSE`),
tarball integrity `sha512-gfen9i8ulD6grHFKSTL/CWuZX1/Bcsc8DNRr0s68QTqGNFWtQSxqK9vrkmi/t3elpjE9D3Q0YG8wq5ZF6HJN7Q==`.

`src/tracker.mjs` bundles them in front of `public/landing.js` (the library keeps its MIT header comment) so every
published page serves one tracking script; the banner runs only for clients with `consentBanner: "cookieconsent"`.
To update: replace the three files from the new npm tarball, record its version and integrity here, run `npm test`.
