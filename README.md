# PizzaHub Server

PizzaHub is a pizza ordering and delivery platform where customers can order pizzas, vendors can manage their menu and orders, and admins can manage the platform.

## Technologies Used

- Node.js
- Express.js
- MongoDB
- Better Auth
- JWT (JSON Web Token)
- ImgBB API
- Stripe (Vendor Premium Subscription)

## Main Features

- Secure authentication and role-based authorization.
- Customer order placement and order cancellation.
- Vendors can add, update, and delete menu items.
- Free vendors can have up to 3 active menu items.
- Premium vendors can manage unlimited menu items.
- Admin can approve or reject menu items.
- Admin can manage and block users.
- Image upload using ImgBB.
- Protected API routes for customers, vendors, and admins.

## Installation

1. Clone the repository.
2. Install dependencies:

```bash
npm install
```

3. Create a `.env` file in the server root directory.
4. Add the required environment variables.

## Environment Variables

```env
PORT=5000
MONGODB_URI=your_mongodb_connection_string
BETTER_AUTH_URL=your_better_auth_url
IMGBB_API_KEY=your_imgbb_api_key
STRIPE_SECRET_KEY=your_stripe_secret_key
```

## Run Locally

```bash
npm start
```

The server will run at:

`http://localhost:5000`

## Database

MongoDB database: `pizzahub`

Collections:
- users
- menuItems
- orders
- transactions

## Notes

- Never commit `.env` files or expose secret API keys.
- The client application communicates with this server through REST APIs.
