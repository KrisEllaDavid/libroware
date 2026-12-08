# LibroWare - Library Management System

LibroWare is a modern library management system built with React, TypeScript, Node.js, Apollo GraphQL, and PostgreSQL. It allows libraries to manage books, users, borrowing, and more through an intuitive interface.

## Installing it at an institution

LibroWare runs on one Linux VM in the institution's datacenter and is used as a web
app across the school network. Installing, HTTPS, backups and updates:
[deploy/README.md](deploy/README.md).

Pushing a `v*` tag builds a release (`.github/workflows/release.yml`): images on
ghcr.io and install bundles, including an offline one, on the GitHub release.
To try the appliance from a checkout on a Linux machine:
`sudo ./deploy/install.sh --build`.

## Project Structure

The project is organized as a monorepo with two main directories:

- `frontend/`: React application built with Vite, TypeScript, and Apollo Client
- `backend/`: Node.js API server with Express, Apollo Server, and Prisma ORM

## Getting Started

### Prerequisites

- Node.js 24 and npm
- Docker Desktop (PostgreSQL runs in a container)
- Git

### Setup Instructions

#### Clone the repository

```bash
git clone https://github.com/your-username/libroware.git
cd libroware
```

#### Backend Setup

See [backend/README.md](backend/README.md): a PostgreSQL container, `.env`, `npm install`,
`npx prisma migrate deploy`, `npm run seed`, then `npm run dev` (API on http://localhost:4000/graphql).

#### Frontend Setup

1. Navigate to the frontend directory:

   ```bash
   cd frontend
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Set up environment variables:

   ```bash
   cp .env.example .env
   ```

4. Start the development server:
   ```bash
   npm run dev
   ```
   The frontend will be available at http://localhost:3000.

## Features

- **User Management**: Register, login, and manage user profiles
- **Book Management**: Add, edit, delete, and search books
- **Borrowing System**: Check out books, return them, track borrowing history
- **Categorization**: Organize books by categories and authors
- **Statistics**: View library statistics and user activity
- **Responsive Design**: Works on desktop, tablet, and mobile devices

## Technology Stack

### Frontend

- React with TypeScript
- Vite for fast development and building
- Apollo Client for GraphQL data fetching
- TailwindCSS for styling
- React Router for navigation

### Backend

- Node.js with TypeScript and Express
- Apollo Server 5 for the GraphQL API
- Prisma ORM for database access
- PostgreSQL for data storage
- JWT for authentication

## Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/your-feature-name`
3. Commit your changes: `git commit -m 'Add some feature'`
4. Push to the branch: `git push origin feature/your-feature-name`
5. Open a pull request

## License

This project is licensed under the MIT License - see the LICENSE file for details. (Copyright KrisEllaDavid)
