
const express = require("express");
const { MongoClient, ObjectId } = require("mongodb");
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

// Get Approved and Active Menu Items with Search, Filter and Sort
app.get("/menu", async (req, res) => {
    try {
        const { search, category, location, sort } = req.query;

        const query = {
            status: "approved",
            isActive: true
        };

        if (search) {
            query.itemName = {
                $regex: search,
                $options: "i"
            };
        }

        if (category) {
            query.category = category;
        }

        if (location) {
            query.location = location;
        }

        let sortOption = {};

        if (sort === "asc") {
            sortOption.price = 1;
        } else if (sort === "desc") {
            sortOption.price = -1;
        }

        const result = await menuCollection
            .find(query)
            .sort(sortOption)
            .toArray();

        res.send(result);

    } catch (error) {
        res.status(500).send({
            message: "Failed to load menu"
        });
    }
});

// Get Single Approved and Active Menu Item
app.get("/menu/:id", async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu item ID"
            });
        }

        const result = await menuCollection.findOne({
            _id: new ObjectId(id),
            status: "approved",
            isActive: true
        });

        if (!result) {
            return res.status(404).send({
                message: "Menu item not found"
            });
        }

        res.send(result);

    } catch (error) {
        res.status(500).send({
            message: "Failed to load menu item"
        });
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

// Update Menu Item
app.patch("/menu/:id", async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu item ID"
            });
        }

        const updatedData = req.body;

        const result = await menuCollection.updateOne(
            { _id: new ObjectId(id) },
            { $set: updatedData }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Menu item not found"
            });
        }

        res.send({
            message: "Menu item updated successfully",
            modifiedCount: result.modifiedCount
        });

    } catch (error) {
        res.status(500).send({
            message: "Failed to update menu item"
        });
    }
});

// Delete Menu Item
app.delete("/menu/:id", async (req, res) => {
    try {
        const id = req.params.id;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu item ID"
            });
        }

        const result = await menuCollection.deleteOne({
            _id: new ObjectId(id)
        });

        if (result.deletedCount === 0) {
            return res.status(404).send({
                message: "Menu item not found"
            });
        }

        res.send({
            message: "Menu item deleted successfully"
        });

    } catch (error) {
        res.status(500).send({
            message: "Failed to delete menu item"
        });
    }
});

connectDB();







