
const multer = require("multer");
const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
const { createRemoteJWKSet, jwtVerify } = require("jose");
require("dotenv").config();

const app = express();

app.use(cors({
    origin: [
        "http://localhost:3000",
        "http://localhost:3001"
    ]
}));

app.use(express.json());

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    }
});

const PORT = process.env.PORT || 5000;
const client = new MongoClient(process.env.MONGODB_URI);

let usersCollection;
let menuCollection;
let ordersCollection;
let transactionsCollection;

const JWKS = createRemoteJWKSet(
    new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`)
);

// Verify JWT and identify logged-in user
async function verifyToken(req, res, next) {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).send({
                message: "Unauthorized access"
            });
        }

        const token = authHeader.split(" ")[1];

        const { payload } = await jwtVerify(token, JWKS);

        if (!payload.sub || !ObjectId.isValid(payload.sub)) {
            return res.status(401).send({
                message: "Invalid token"
            });
        }

        const user = await usersCollection.findOne({
            _id: new ObjectId(payload.sub)
        });

        if (!user) {
            return res.status(401).send({
                message: "User not found"
            });
        }

        if (user.isBlocked) {
            return res.status(403).send({
                message: "Your account is blocked"
            });
        }

        req.user = user;
        next();

    } catch (error) {
        console.log("JWT Verification Error:", error.message);

        return res.status(401).send({
            message: "Invalid or expired token"
        });
    }
}

// Verify vendor role
function verifyVendor(req, res, next) {
    if (req.user.role !== "vendor") {
        return res.status(403).send({
            message: "Only vendors can access this resource"
        });
    }

    next();
}
// Verify customer role
function verifyCustomer(req, res, next) {
    if (req.user.role !== "customer") {
        return res.status(403).send({
            message: "Only customers can access this resource"
        });
    }

    next();
}
function verifyAdmin(req, res, next) {
    if (req.user.role !== "admin") {
        return res.status(403).json({
            message: "Admin access required",
        });
    }

    next();
}
// Get pending menu items (Admin only)
app.get("/admin/pending-menu", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const pendingItems = await menuCollection
            .find({ status: "pending" })
            .sort({ createdAt: -1 })
            .toArray();

        res.status(200).json(pendingItems);
    } catch (error) {
        res.status(500).json({
            message: "Failed to fetch pending menu items",
        });
    }
});
// Approve or Reject Menu Item (Admin Only)
app.patch("/admin/menu/:id", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid menu item ID"
            });
        }

        if (!["approved", "rejected"].includes(status)) {
            return res.status(400).send({
                message: "Invalid menu item status"
            });
        }

        const result = await menuCollection.updateOne(
            {
                _id: new ObjectId(id),
                status: "pending"
            },
            {
                $set: { status }
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Pending menu item not found"
            });
        }

        res.send({
            message: `Menu item ${status} successfully`
        });

    } catch (error) {
        console.log("Admin Menu Update Error:", error);

        res.status(500).send({
            message: "Failed to update menu item"
        });
    }
});
// Get Logged-in Customer's Orders
app.get(
    "/customer/orders",
    verifyToken,
    verifyCustomer,
    async (req, res) => {
        try {
            const customerOrders = await ordersCollection
                .find({
                    customerId: req.user._id.toString()
                })
                .sort({ createdAt: -1 })
                .toArray();

            const ordersWithDetails = await Promise.all(
                customerOrders.map(async (order) => {
                    let menuItem = null;

                    if (ObjectId.isValid(order.itemId)) {
                        menuItem = await menuCollection.findOne({
                            _id: new ObjectId(order.itemId)
                        });
                    }

                    return {
                        ...order,
                        itemName: menuItem?.itemName || order.itemName || "Pizza",
                        price: menuItem?.price ?? order.price ?? 0
                    };
                })
            );

            res.status(200).send(ordersWithDetails);

        } catch (error) {
            console.log("Customer Orders Error:", error);

            res.status(500).send({
                message: "Failed to load customer orders"
            });
        }
    }
);

// Place New Order (Customer Only)
app.post("/orders", verifyToken, verifyCustomer, async (req, res) => {
    try {
        const { itemId, deliveryDate, deliveryAddress, message } = req.body;

        // Validate input
        if (!itemId || !deliveryDate || !deliveryAddress?.trim()) {
            return res.status(400).send({
                message: "Pizza, delivery date and address are required"
            });
        }

        if (!ObjectId.isValid(itemId)) {
            return res.status(400).send({
                message: "Invalid pizza ID"
            });
        }

        const selectedDate = new Date(`${deliveryDate}T00:00:00`);

        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) ||
            Number.isNaN(selectedDate.getTime())
        ) {
            return res.status(400).send({
                message: "Invalid delivery date"
            });
        }

        // Find approved and active pizza
        const menuItem = await menuCollection.findOne({
            _id: new ObjectId(itemId),
            status: "approved",
            isActive: true
        });

        if (!menuItem) {
            return res.status(404).send({
                message: "Pizza is not available"
            });
        }

        // Prevent vendor from ordering own pizza
        if (menuItem.vendorId === req.user._id.toString()) {
            return res.status(403).send({
                message: "You cannot order your own pizza"
            });
        }

        // Prevent duplicate active orders for same pizza and date
        const existingOrder = await ordersCollection.findOne({
            itemId: itemId,
            customerId: req.user._id.toString(),
            deliveryDate: deliveryDate,
            status: { $in: ["pending", "accepted"] }
        });

        if (existingOrder) {
            return res.status(409).send({
                message: "You already have an active order for this pizza on this date"
            });
        }

        // Create order
        const newOrder = {
            itemId: itemId,
            itemName: menuItem.itemName,
            price: menuItem.price,
            vendorId: menuItem.vendorId,
            customerId: req.user._id.toString(),
            deliveryDate: deliveryDate,
            deliveryAddress: deliveryAddress.trim(),
            message: message?.trim() || "",
            status: "pending",
            createdAt: new Date()
        };

        const result = await ordersCollection.insertOne(newOrder);

        res.status(201).send({
            message: "Order placed successfully!",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.log("Place Order Error:", error);

        res.status(500).send({
            message: "Failed to place order"
        });
    }
});

// Get Vendor's Orders (Vendor Only)
app.get("/vendor/orders", verifyToken, verifyVendor, async (req, res) => {
    try {
        const vendorOrders = await ordersCollection
            .find({
                vendorId: req.user._id.toString()
            })
            .sort({ createdAt: -1 })
            .toArray();

        const ordersWithDetails = await Promise.all(
            vendorOrders.map(async (order) => {
                const customer = await usersCollection.findOne(
                    { _id: new ObjectId(order.customerId) },
                    { projection: { name: 1, email: 1, image: 1 } }
                );

                return {
                    ...order,
                    customerName: customer?.name || "Customer",
                    customerEmail: customer?.email || ""
                };
            })
        );

        res.status(200).send(ordersWithDetails);

    } catch (error) {
        console.log("Vendor Orders Error:", error);

        res.status(500).send({
            message: "Failed to load vendor orders"
        });
    }
});

// Accept or Reject Order (Vendor Only)
app.patch("/vendor/orders/:id", verifyToken, verifyVendor, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid order ID"
            });
        }

        if (!["accepted", "rejected"].includes(status)) {
            return res.status(400).send({
                message: "Status must be accepted or rejected"
            });
        }

        const result = await ordersCollection.updateOne(
            {
                _id: new ObjectId(id),
                vendorId: req.user._id.toString(),
                status: "pending"
            },
            {
                $set: { status }
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Pending order not found or already processed"
            });
        }

        res.send({
            message: `Order ${status} successfully`
        });

    } catch (error) {
        console.log("Update Vendor Order Error:", error);

        res.status(500).send({
            message: "Failed to update order"
        });
    }
});


// Connect MongoDB
async function connectDB() {
    try {
        await client.connect();

        console.log("MongoDB Connected Successfully!");

        const db = client.db("pizzahub");

        usersCollection = db.collection("users");
        menuCollection = db.collection("menuItems");
        ordersCollection = db.collection("orders");
        transactionsCollection = db.collection("transactions");

        app.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}`);
        });

    } catch (error) {
        console.log("MongoDB Connection Failed:", error);
    }
}

// Upload Image to ImgBB (Vendor Only)
app.post(
    "/upload",
    verifyToken,
    verifyVendor,
    upload.single("image"),
    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).send({
                    message: "Please select an image"
                });
            }

            if (!req.file.mimetype.startsWith("image/")) {
                return res.status(400).send({
                    message: "Only image files are allowed"
                });
            }

            if (!process.env.IMGBB_API_KEY) {
                return res.status(500).send({
                    message: "Image upload service is not configured"
                });
            }

            const imageBase64 = req.file.buffer.toString("base64");

            const formData = new URLSearchParams();
            formData.append("image", imageBase64);

            const response = await fetch(
                `https://api.imgbb.com/1/upload?key=${process.env.IMGBB_API_KEY}`,
                {
                    method: "POST",
                    body: formData
                }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
                return res.status(500).send({
                    message: "Image upload failed"
                });
            }

            res.send({
                message: "Image uploaded successfully",
                imageUrl: data.data.display_url
            });

        } catch (error) {
            console.log("Image Upload Error:", error);

            res.status(500).send({
                message: "Failed to upload image"
            });
        }
    }
);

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
        console.log("Menu Error:", error);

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
        console.log("Single Menu Error:", error);

        res.status(500).send({
            message: "Failed to load menu item"
        });
    }
});

// Add New Menu Item (Vendor Only)
app.post("/menu", verifyToken, verifyVendor, async (req, res) => {
    try {
        const {
            itemName,
            category,
            description,
            price,
            location,
            images
        } = req.body;

        if (
            !itemName ||
            !category ||
            !description ||
            !location ||
            !Array.isArray(images) ||
            images.length === 0 ||
            typeof price !== "number" ||
            price <= 0
        ) {
            return res.status(400).send({
                message: "Please provide valid menu item information"
            });
        }

        const activeItems = await menuCollection.countDocuments({
            vendorId: req.user._id.toString(),
            isActive: true
        });

        if (
            req.user.subscriptionPlan !== "premium" &&
            activeItems >= 3
        ) {
            return res.status(403).send({
                message: "Free plan allows only 3 active menu items"
            });
        }

        const newItem = {
            vendorId: req.user._id.toString(),
            itemName,
            category,
            description,
            price,
            location,
            images,
            status: "pending",
            isActive: true,
            createdAt: new Date()
        };

        const result = await menuCollection.insertOne(newItem);

        res.status(201).send({
            message: "Menu item submitted for admin approval",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.log("Add Menu Error:", error);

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
        console.log("Update Menu Error:", error);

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
        console.log("Delete Menu Error:", error);

        res.status(500).send({
            message: "Failed to delete menu item"
        });
    }
});

connectDB();

