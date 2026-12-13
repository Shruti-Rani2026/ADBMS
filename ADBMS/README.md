# CampusRide (Smart Campus Bus System)

React frontend, Node/Express API, MySQL database.

## 1. Database
Open `database/schema.sql` in MySQL Workbench and run the whole script.
It creates a new database called `campus_ride_db` with tables, a view, an index, a function, a trigger, a stored procedure and sample data.

## 2. Backend
```
cd server
copy .env.example .env      (on Mac/Linux: cp .env.example .env)
```
Open `.env` and put your MySQL password in. Then:
```
npm install
npm start
```
The API runs on http://localhost:3001. On first start it creates the admin login: admin@campus.edu / admin123.

## 3. Frontend
In a second terminal:
```
cd client
npm install
npm run dev
```
Open http://localhost:5173. The 5 second splash screen plays first.

## Logins
- Students: create an account on the register screen.
- Admin: admin@campus.edu / admin123 (adds a Control room tab).

## Where each ADBMS concept lives
- Constraints, keys, CHECK, ENUM, indexes: `database/schema.sql` tables
- View: `v_registered_students` (admin pass count)
- Function: `fn_bus_occupancy` (seats taken today)
- Trigger: `trg_boarding_rules` (needs a pass, blocks full buses)
- Procedure with transaction, savepoint, rollback, commit: `sp_register_student`
- Joins, subquery, aggregate, GROUP BY, HAVING: `server/index.js` (buses, admin overview)
