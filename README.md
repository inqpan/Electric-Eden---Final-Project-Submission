# Electric Eden

Electric Eden is a personal blog and community website inspired by the early internet.

## Features

- Articles and poetry
- Art gallery
- Digital mixtapes with Spotify embeds
- Guestbook
- Community submissions and comments
- Seasonal themes
- Webmaster dashboard
- Visitor counter

## How it works

The website uses HTML, CSS, JavaScript, Express and SQLite. Express handles requests and CRUD operations, while SQLite stores the site's content. Community submissions are approved by the webmaster before being published.

## How to run

1. Open the project in VS Code.
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and set the admin password and session secret.
4. Run `npm start`.
5. Go to http://localhost:3000.

The webmaster dashboard is at `/admin/login` and the articles API can be tested at `/api/articles`.
