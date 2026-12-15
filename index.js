
const express = require("express");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 5000;
const client = new MongoClient(process.env.MONGODB_URI);

let usersCollection;
let menuCollection;
let ordersCollection;

async function connectDB() {
    try {
        await client.connect();

        console.log("MongoDB Connected Successfully!");

        const db = client.db("pizzahub");

        usersCollection = db.collection("users");
        menuCollection = db.collection("menuItems");
        ordersCollection = db.collection("orders");

        app.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}`);
        });

    } catch (error) {
        console.log("MongoDB Connection Failed:", error);
    }
}

// Get All Menu Items
app.get("/menu", async (req, res) => {
    try {
        const result = await menuCollection.find().toArray();
        res.send(result);
    } catch (error) {
        res.status(500).send({ message: "Failed to load menu" });
    }
});
// Add New Menu Item
app.post("/menu", async (req, res) => {
    try {
        const newItem = req.body;

        const result = await menuCollection.insertOne(newItem);

        res.send({
            message: "Menu item added successfully",
            insertedId: result.insertedId
        });

    } catch (error) {
        res.status(500).send({
            message: "Failed to add menu item"
        });
    }
});

connectDB();


