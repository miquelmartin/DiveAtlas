export const signInPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in | DiveAtlas</title>
  <style>
    :root { color-scheme: light dark; font: 100%/1.5 system-ui, sans-serif; }
    main { max-width: 29rem; margin: 10vh auto; padding: 1.5rem; }
    label { display: block; font-weight: 600; }
    button { font: inherit; padding: .5rem 1rem; margin-right: 1rem; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <h1>Sign in to DiveAtlas</h1>
    <form method="post">
      <label><input type="checkbox" name="remember" value="1" checked aria-describedby="shared">
        Keep me signed in on this browser for up to 365 days</label>
      <p id="shared">On a shared device, uncheck this for a browser session of up to 8 hours.
        Use a private window to avoid leaving a cached dive library behind.</p>
      <p>This remembers your DiveAtlas sign-in, not your Microsoft password.
        Signing out or clearing cookies ends it sooner.</p>
      <button type="submit">Continue with Microsoft</button><a href="/">Cancel</a>
    </form>
  </main>
</body>
</html>`;
