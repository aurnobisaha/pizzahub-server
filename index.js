const multer = require("multer");
const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
const { createRemoteJWKSet, jwtVerify } = require("jose");
require("dotenv").config();
const Stripe = require("stripe");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();

const allowedOrigins = [
    "http://localhost:3000",
    "http://localhost:3001"
];

// Frontend live link thakle Vercel Environment Variable e CLIENT_URL hishabe dio
if (process.env.CLIENT_URL) {
    allowedOrigins.push(process.env.CLIENT_URL);
}

app.use(cors({
    origin: allowedOrigins
}));

app.use(express.json());

app.get("/", (req, res) => {
    res.send("<title>PizzaHub Server</title><h3>PizzaHub server is running!</h3>");
});

// Database connect hoye na asha porjonto request wait korbe (Vercel fix)
app.use(async (req, res, next) => {
    await connectDB();

    if (!usersCollection) {
        return res.status(503).send({
            message: "Database is not connected, please try again"
        });
    }

    next();
});

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    }
});

const PORT = process.env.PORT || 5000;
let client;
let dbPromise = null;

let usersCollection;
let menuCollection;
let ordersCollection;
let transactionsCollection;

const JWKS = createRemoteJWKSet(
    new URL(`${process.env.BETTER_AUTH_URL}/api/auth/jwks`)
);

// ===============================
// Authentication Middleware
// ===============================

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

function verifyVendor(req, res, next) {
    if (req.user.role !== "vendor") {
        return res.status(403).send({
            message: "Only vendors can access this resource"
        });
    }

    next();
}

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
        return res.status(403).send({
            message: "Admin access required"
        });
    }

    next();
}

// ===============================
// Admin APIs
// ===============================

app.get(
    "/admin/menu-stats",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const [total, pending, approved, rejected] = await Promise.all([
                menuCollection.countDocuments({}),
                menuCollection.countDocuments({ status: "pending" }),
                menuCollection.countDocuments({ status: "approved" }),
                menuCollection.countDocuments({ status: "rejected" })
            ]);

            res.status(200).send({
                total,
                pending,
                approved,
                rejected
            });

        } catch (error) {
            console.log("Admin Menu Statistics Error:", error);

            res.status(500).send({
                message: "Failed to load menu statistics"
            });
        }
    }
);

app.get(
    "/admin/pending-menu",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const pendingItems = await menuCollection
                .find({ status: "pending" })
                .sort({ createdAt: -1 })
                .toArray();

            res.status(200).send(pendingItems);

        } catch (error) {
            console.log("Pending Menu Error:", error);

            res.status(500).send({
                message: "Failed to fetch pending menu items"
            });
        }
    }
);

app.patch(
    "/admin/menu/:id",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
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
    }
);

app.get(
    "/admin/users",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const users = await usersCollection.find(
                {
                    role: { $in: ["customer", "vendor"] }
                },
                {
                    projection: {
                        name: 1,
                        email: 1,
                        image: 1,
                        role: 1,
                        isBlocked: 1,
                        businessName: 1,
                        subscriptionPlan: 1
                    }
                }
            ).sort({ name: 1 }).toArray();

            res.status(200).send(users);

        } catch (error) {
            console.log("Admin Users Error:", error);

            res.status(500).send({
                message: "Failed to load users"
            });
        }
    }
);

app.patch(
    "/admin/users/:id/block",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const { id } = req.params;
            const { isBlocked } = req.body;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({
                    message: "Invalid user ID"
                });
            }

            if (typeof isBlocked !== "boolean") {
                return res.status(400).send({
                    message: "isBlocked must be true or false"
                });
            }

            const result = await usersCollection.updateOne(
                {
                    _id: new ObjectId(id),
                    role: { $in: ["customer", "vendor"] }
                },
                {
                    $set: { isBlocked }
                }
            );

            if (result.matchedCount === 0) {
                return res.status(404).send({
                    message: "Customer or vendor not found"
                });
            }

            res.status(200).send({
                message: isBlocked
                    ? "User blocked successfully"
                    : "User unblocked successfully"
            });

        } catch (error) {
            console.log("Block User Error:", error);

            res.status(500).send({
                message: "Failed to update user status"
            });
        }
    }
);

app.get(
    "/admin/transactions",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const transactions = await transactionsCollection
                .aggregate([
                    {
                        $sort: { createdAt: -1 }
                    },
                    {
                        $lookup: {
                            from: "users",
                            let: { vendorId: "$vendorId" },
                            pipeline: [
                                {
                                    $match: {
                                        $expr: {
                                            $eq: [
                                                { $toString: "$_id" },
                                                "$$vendorId"
                                            ]
                                        }
                                    }
                                },
                                {
                                    $project: {
                                        name: 1,
                                        email: 1,
                                        businessName: 1
                                    }
                                }
                            ],
                            as: "vendor"
                        }
                    },
                    {
                        $unwind: {
                            path: "$vendor",
                            preserveNullAndEmptyArrays: true
                        }
                    }
                ])
                .toArray();

            res.status(200).send(transactions);

        } catch (error) {
            console.log("Admin Transactions Error:", error);

            res.status(500).send({
                message: "Failed to load transactions"
            });
        }
    }
);

// ===============================
// Customer Order APIs
// ===============================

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

app.patch(
    "/customer/orders/:id/cancel",
    verifyToken,
    verifyCustomer,
    async (req, res) => {
        try {
            const { id } = req.params;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({
                    message: "Invalid order ID"
                });
            }

            const result = await ordersCollection.updateOne(
                {
                    _id: new ObjectId(id),
                    customerId: req.user._id.toString(),
                    status: "pending"
                },
                {
                    $set: {
                        status: "cancelled"
                    }
                }
            );

            if (result.matchedCount === 0) {
                return res.status(404).send({
                    message: "Pending order not found or cannot be cancelled"
                });
            }

            res.status(200).send({
                message: "Order cancelled successfully!"
            });

        } catch (error) {
            console.log("Cancel Order Error:", error);

            res.status(500).send({
                message: "Failed to cancel order"
            });
        }
    }
);

app.post(
    "/orders",
    verifyToken,
    verifyCustomer,
    async (req, res) => {
        try {
            const {
                itemId,
                deliveryDate,
                deliveryAddress,
                message
            } = req.body;

            if (
                !itemId ||
                !deliveryDate ||
                typeof deliveryAddress !== "string" ||
                !deliveryAddress.trim()
            ) {
                return res.status(400).send({
                    message: "Pizza, delivery date and address are required"
                });
            }

            if (!ObjectId.isValid(itemId)) {
                return res.status(400).send({
                    message: "Invalid pizza ID"
                });
            }

            // FIX: added "Z" so the date is parsed as UTC (timezone bug fix)
            const selectedDate = new Date(`${deliveryDate}T00:00:00Z`);

            if (
                !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) ||
                Number.isNaN(selectedDate.getTime()) ||
                selectedDate.toISOString().slice(0, 10) !== deliveryDate
            ) {
                return res.status(400).send({
                    message: "Invalid delivery date"
                });
            }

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

            if (menuItem.vendorId === req.user._id.toString()) {
                return res.status(403).send({
                    message: "You cannot order your own pizza"
                });
            }

            const existingOrder = await ordersCollection.findOne({
                itemId,
                customerId: req.user._id.toString(),
                deliveryDate,
                status: { $in: ["pending", "accepted"] }
            });

            if (existingOrder) {
                return res.status(409).send({
                    message: "You already have an active order for this pizza on this date"
                });
            }

            const newOrder = {
                itemId,
                itemName: menuItem.itemName,
                price: menuItem.price,
                vendorId: menuItem.vendorId,
                customerId: req.user._id.toString(),
                deliveryDate,
                deliveryAddress: deliveryAddress.trim(),
                message: typeof message === "string" ? message.trim() : "",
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
    }
);

// ===============================
// Vendor Order APIs
// ===============================

app.get(
    "/vendor/orders",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const vendorOrders = await ordersCollection
                .find({
                    vendorId: req.user._id.toString()
                })
                .sort({ createdAt: -1 })
                .toArray();

            const ordersWithDetails = await Promise.all(
                vendorOrders.map(async (order) => {
                    let customer = null;

                    if (ObjectId.isValid(order.customerId)) {
                        customer = await usersCollection.findOne(
                            { _id: new ObjectId(order.customerId) },
                            {
                                projection: {
                                    name: 1,
                                    email: 1,
                                    image: 1
                                }
                            }
                        );
                    }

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
    }
);

app.patch(
    "/vendor/orders/:id",
    verifyToken,
    verifyVendor,
    async (req, res) => {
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
    }
);

// ===============================
// Vendor Menu APIs
// ===============================

app.get(
    "/vendor/menu",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const vendorItems = await menuCollection
                .find({
                    vendorId: req.user._id.toString()
                })
                .sort({ createdAt: -1 })
                .toArray();

            res.status(200).send(vendorItems);

        } catch (error) {
            console.log("Vendor Menu Error:", error);

            res.status(500).send({
                message: "Failed to load your menu items"
            });
        }
    }
);

// ===============================
// Image Upload API
// ===============================

app.post(
    "/upload",
    verifyToken,
    (req, res, next) => {
        // Customer, Vendor and Admin can upload images
        if (!["vendor", "customer", "admin"].includes(req.user.role)) {
            return res.status(403).send({
                message: "You are not allowed to upload images"
            });
        }

        next();
    },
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

// ===============================
// Public Menu APIs
// ===============================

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

        const priceSort = {};

        if (sort === "asc") {
            priceSort.price = 1;
        } else if (sort === "desc") {
            priceSort.price = -1;
        }

        const result = await menuCollection.aggregate([
            { $match: query },
            {
                $lookup: {
                    from: "users",
                    let: { vendorId: "$vendorId" },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $eq: [
                                        { $toString: "$_id" },
                                        "$$vendorId"
                                    ]
                                }
                            }
                        },
                        {
                            $project: {
                                subscriptionPlan: 1
                            }
                        }
                    ],
                    as: "vendor"
                }
            },
            {
                $addFields: {
                    isPremiumVendor: {
                        $eq: [
                            { $arrayElemAt: ["$vendor.subscriptionPlan", 0] },
                            "premium"
                        ]
                    }
                }
            },
            {
                $sort: {
                    isPremiumVendor: -1,
                    ...priceSort
                }
            },
            {
                $project: {
                    vendor: 0
                }
            }
        ]).toArray();

        res.send(result);

    } catch (error) {
        console.log("Menu Error:", error);

        res.status(500).send({
            message: "Failed to load menu"
        });
    }
});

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

// ===============================
// Vendor Add Menu API
// ===============================

app.post(
    "/menu",
    verifyToken,
    verifyVendor,
    async (req, res) => {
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
    }
);

// ===============================
// Update Own Menu Item
// ===============================

app.patch(
    "/menu/:id",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const id = req.params.id;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({
                    message: "Invalid menu item ID"
                });
            }

            const {
                itemName,
                category,
                description,
                price,
                location,
                images,
                isActive
            } = req.body;

            const updatedData = {};

            if (itemName !== undefined) {
                if (typeof itemName !== "string" || !itemName.trim()) {
                    return res.status(400).send({
                        message: "Invalid item name"
                    });
                }
                updatedData.itemName = itemName.trim();
            }

            if (category !== undefined) {
                updatedData.category = category;
            }

            if (description !== undefined) {
                updatedData.description = description;
            }

            if (location !== undefined) {
                updatedData.location = location;
            }

            if (images !== undefined) {
                if (!Array.isArray(images)) {
                    return res.status(400).send({
                        message: "Invalid images"
                    });
                }
                updatedData.images = images;
            }

            if (price !== undefined) {
                if (typeof price !== "number" || price <= 0) {
                    return res.status(400).send({
                        message: "Invalid price"
                    });
                }
                updatedData.price = price;
            }

            if (isActive !== undefined) {
                if (typeof isActive !== "boolean") {
                    return res.status(400).send({
                        message: "Invalid availability status"
                    });
                }

                if (isActive === true) {
                    const activeItems = await menuCollection.countDocuments({
                        vendorId: req.user._id.toString(),
                        isActive: true
                    });

                    const currentItem = await menuCollection.findOne({
                        _id: new ObjectId(id),
                        vendorId: req.user._id.toString()
                    });

                    if (!currentItem) {
                        return res.status(404).send({
                            message: "Menu item not found"
                        });
                    }

                    if (
                        !currentItem.isActive &&
                        req.user.subscriptionPlan !== "premium" &&
                        activeItems >= 3
                    ) {
                        return res.status(403).send({
                            message: "Free plan allows only 3 active menu items"
                        });
                    }
                }

                updatedData.isActive = isActive;
            }

            if (Object.keys(updatedData).length === 0) {
                return res.status(400).send({
                    message: "No valid information provided"
                });
            }

            const result = await menuCollection.updateOne(
                {
                    _id: new ObjectId(id),
                    vendorId: req.user._id.toString()
                },
                {
                    $set: updatedData
                }
            );

            if (result.matchedCount === 0) {
                return res.status(404).send({
                    message: "Menu item not found"
                });
            }

            res.send({
                message: "Menu item updated successfully"
            });

        } catch (error) {
            console.log("Update Menu Error:", error);

            res.status(500).send({
                message: "Failed to update menu item"
            });
        }
    }
);

// ===============================
// Delete Own Menu Item
// ===============================

app.delete(
    "/menu/:id",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const id = req.params.id;

            if (!ObjectId.isValid(id)) {
                return res.status(400).send({
                    message: "Invalid menu item ID"
                });
            }

            const result = await menuCollection.deleteOne({
                _id: new ObjectId(id),
                vendorId: req.user._id.toString()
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
    }
);

// ===============================
// Vendor Profile API
// ===============================

app.patch(
    "/vendor/profile",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const { name, businessName, image } = req.body;

            if (
                typeof name !== "string" ||
                !name.trim() ||
                typeof businessName !== "string" ||
                !businessName.trim()
            ) {
                return res.status(400).send({
                    message: "Name and business name are required"
                });
            }

            const updateData = {
                name: name.trim(),
                businessName: businessName.trim()
            };

            if (image !== undefined) {
                if (typeof image !== "string" || !image.trim()) {
                    return res.status(400).send({
                        message: "Invalid profile image"
                    });
                }

                updateData.image = image.trim();
            }

            await usersCollection.updateOne(
                { _id: req.user._id },
                {
                    $set: updateData
                }
            );

            res.send({
                message: "Profile updated successfully"
            });

        } catch (error) {
            console.log("Vendor Profile Update Error:", error);

            res.status(500).send({
                message: "Failed to update profile"
            });
        }
    }
);

// ===============================
// Admin Profile API
// ===============================

app.patch(
    "/admin/profile",
    verifyToken,
    verifyAdmin,
    async (req, res) => {
        try {
            const { name, image } = req.body;

            if (typeof name !== "string" || !name.trim()) {
                return res.status(400).send({
                    message: "Name is required"
                });
            }

            const updateData = {
                name: name.trim()
            };

            if (image !== undefined) {
                if (typeof image !== "string" || !image.trim()) {
                    return res.status(400).send({
                        message: "Invalid profile image"
                    });
                }

                updateData.image = image.trim();
            }

            await usersCollection.updateOne(
                { _id: req.user._id },
                {
                    $set: updateData
                }
            );

            res.send({
                message: "Profile updated successfully"
            });

        } catch (error) {
            console.log("Admin Profile Update Error:", error);

            res.status(500).send({
                message: "Failed to update profile"
            });
        }
    }
);

// ===============================
// Customer Profile API
// ===============================

app.patch(
    "/customer/profile",
    verifyToken,
    verifyCustomer,
    async (req, res) => {
        try {
            const { name, image } = req.body;

            if (typeof name !== "string" || !name.trim()) {
                return res.status(400).send({
                    message: "Name is required"
                });
            }

            const updateData = {
                name: name.trim()
            };

            if (image !== undefined) {
                if (typeof image !== "string" || !image.trim()) {
                    return res.status(400).send({
                        message: "Invalid profile image"
                    });
                }

                updateData.image = image.trim();
            }

            await usersCollection.updateOne(
                { _id: req.user._id },
                {
                    $set: updateData
                }
            );

            res.send({
                message: "Profile updated successfully"
            });

        } catch (error) {
            console.log("Customer Profile Update Error:", error);

            res.status(500).send({
                message: "Failed to update profile"
            });
        }
    }
);

// ===============================
// MongoDB Connection
// ===============================

function connectDB() {
    if (!dbPromise) {
        dbPromise = (async () => {
            try {
                client = new MongoClient(process.env.MONGODB_URI, {
                    serverSelectionTimeoutMS: 10000
                });

                await client.connect();

                console.log("MongoDB Connected Successfully!");

                const db = client.db("pizzahub");

                usersCollection = db.collection("users");
                menuCollection = db.collection("menuItems");
                ordersCollection = db.collection("orders");
                transactionsCollection = db.collection("transactions");

                // Vercel e app.listen lagbe na, shudhu local e chalbe
                if (!process.env.VERCEL) {
                    app.listen(PORT, () => {
                        console.log(`Server is running on port ${PORT}`);
                    });
                }

            } catch (error) {
                console.log("MongoDB Connection Failed:", error);
                // fail hole porer request e abar try korbe
                dbPromise = null;
            }
        })();
    }

    return dbPromise;
}

// ===============================
// Get Vendor Subscription
// ===============================

app.get(
    "/vendor/subscription",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            res.status(200).send({
                subscriptionPlan: req.user.subscriptionPlan || "free"
            });
        } catch (error) {
            console.log("Vendor Subscription Error:", error);

            res.status(500).send({
                message: "Failed to load subscription"
            });
        }
    }
);

// Verify Vendor Subscription Payment
app.post(
    "/vendor/subscription/verify",
    verifyToken,
    verifyVendor,
    async (req, res) => {
        try {
            const { sessionId } = req.body;

            if (!sessionId) {
                return res.status(400).send({
                    error: "Session ID is required"
                });
            }

            // Retrieve Checkout Session
            const session = await stripe.checkout.sessions.retrieve(
                sessionId
            );

            if (
                session.mode !== "subscription" ||
                session.status !== "complete" ||
                !["paid", "no_payment_required"].includes(
                    session.payment_status
                )
            ) {
                return res.status(400).send({
                    error: "Payment is not completed"
                });
            }

            // Check payment owner
            if (
                session.metadata?.userId !==
                req.user._id.toString()
            ) {
                return res.status(403).send({
                    error: "This payment does not belong to you"
                });
            }

            // Get Subscription ID
            const subscriptionId =
                typeof session.subscription === "string"
                    ? session.subscription
                    : session.subscription?.id;

            if (!subscriptionId) {
                return res.status(400).send({
                    error: "Subscription not found"
                });
            }

            // Retrieve complete Subscription
            const subscription =
                await stripe.subscriptions.retrieve(subscriptionId);

            if (
                !["active", "trialing"].includes(
                    subscription.status
                )
            ) {
                return res.status(400).send({
                    error: "Subscription is not active"
                });
            }

            // Get subscription expiry timestamp
            const periodEnd =
                subscription.current_period_end ||
                subscription.items?.data?.[0]?.current_period_end;

            if (
                !periodEnd ||
                !Number.isFinite(Number(periodEnd))
            ) {
                console.log(
                    "Subscription Expiry Data:",
                    subscription
                );

                return res.status(400).send({
                    error: "Subscription expiry date not found"
                });
            }

            const expiresAt = new Date(
                Number(periodEnd) * 1000
            );

            if (Number.isNaN(expiresAt.getTime())) {
                return res.status(400).send({
                    error: "Invalid subscription expiry date"
                });
            }

            // Update User Collection
            await usersCollection.updateOne(
                {
                    _id: req.user._id
                },
                {
                    $set: {
                        subscriptionPlan: "premium",
                        subscriptionExpiresAt: expiresAt
                    }
                }
            );

            // Save Transaction
            await transactionsCollection.updateOne(
                {
                    stripeSessionId: session.id
                },
                {
                    $set: {
                        userId: req.user._id,
                        vendorId: req.user._id.toString(),
                        email:
                            session.customer_details?.email ||
                            session.customer_email ||
                            req.user.email,
                        amount: (session.amount_total || 0) / 100,
                        currency: session.currency,
                        status: "paid",
                        type: "subscription",
                        stripeSessionId: session.id,
                        subscriptionId: subscription.id,
                        createdAt: new Date()
                    }
                },
                {
                    upsert: true
                }
            );

            res.send({
                success: true,
                message: "Premium subscription activated successfully",
                subscriptionExpiresAt: expiresAt
            });

        } catch (error) {
            console.error(
                "Subscription Verification Error:",
                error
            );

            res.status(500).send({
                error: "Failed to verify subscription"
            });
        }
    }
);

connectDB();

module.exports = app;