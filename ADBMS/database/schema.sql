-- CampusRide: fresh database for the Smart Campus Bus System (MySQL 8+)
DROP DATABASE IF EXISTS campus_ride_db;
CREATE DATABASE campus_ride_db;
USE campus_ride_db;

CREATE TABLE students (
  student_id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  roll_number VARCHAR(20) NOT NULL UNIQUE,
  department VARCHAR(60),
  study_year TINYINT NOT NULL CHECK (study_year BETWEEN 1 AND 6),
  email VARCHAR(100) NOT NULL UNIQUE,
  phone VARCHAR(15),
  password_hash VARCHAR(200) NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE drivers (
  driver_id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  license_no VARCHAR(30) NOT NULL UNIQUE,
  phone VARCHAR(15)
);

CREATE TABLE routes (
  route_id INT AUTO_INCREMENT PRIMARY KEY,
  origin VARCHAR(50) NOT NULL,
  destination VARCHAR(50) NOT NULL,
  distance_km DECIMAL(5,2) NOT NULL CHECK (distance_km > 0)
);

CREATE TABLE buses (
  bus_id INT AUTO_INCREMENT PRIMARY KEY,
  bus_no VARCHAR(20) NOT NULL UNIQUE,
  capacity INT NOT NULL CHECK (capacity > 0),
  driver_id INT,
  route_id INT,
  state ENUM('Ready','Started','Travelling','Returning') NOT NULL DEFAULT 'Ready',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (driver_id) REFERENCES drivers(driver_id),
  FOREIGN KEY (route_id) REFERENCES routes(route_id)
);

CREATE TABLE schedules (
  schedule_id INT AUTO_INCREMENT PRIMARY KEY,
  bus_id INT NOT NULL,
  leg ENUM('Central to Airport','Airport to Central') NOT NULL,
  departs TIME NOT NULL,
  arrives TIME NOT NULL,
  FOREIGN KEY (bus_id) REFERENCES buses(bus_id),
  CHECK (arrives > departs)
);

CREATE TABLE registrations (
  registration_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL UNIQUE,
  registered_on DATE NOT NULL DEFAULT (CURRENT_DATE),
  status ENUM('Pending','Registered','Cancelled') NOT NULL DEFAULT 'Pending',
  FOREIGN KEY (student_id) REFERENCES students(student_id) ON DELETE CASCADE
);

CREATE TABLE payments (
  payment_id INT AUTO_INCREMENT PRIMARY KEY,
  registration_id INT NOT NULL,
  amount DECIMAL(8,2) NOT NULL CHECK (amount > 0),
  paid_on DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (registration_id) REFERENCES registrations(registration_id) ON DELETE CASCADE
);

CREATE TABLE boardings (
  boarding_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  bus_id INT NOT NULL,
  boarded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(student_id),
  FOREIGN KEY (bus_id) REFERENCES buses(bus_id),
  INDEX idx_board_student (student_id, boarded_at),
  INDEX idx_board_bus (bus_id, boarded_at),
  -- A student may board only ONE bus per day (functional unique key)
  UNIQUE KEY idx_one_bus_per_day (student_id, (DATE(boarded_at)))
);

-- ADMIN AUDIT TRAIL
CREATE TABLE audit_log (
  log_id INT AUTO_INCREMENT PRIMARY KEY,
  admin_id INT,
  action VARCHAR(60) NOT NULL,
  entity VARCHAR(40) NOT NULL,
  entity_id VARCHAR(40),
  detail VARCHAR(255),
  logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_when (logged_at),
  FOREIGN KEY (admin_id) REFERENCES students(student_id) ON DELETE SET NULL
);

-- VIEW
CREATE VIEW v_registered_students AS
SELECT s.student_id, s.full_name, s.roll_number, s.department, r.registered_on,
       IFNULL(SUM(p.amount),0) AS paid
FROM students s
JOIN registrations r ON r.student_id = s.student_id
LEFT JOIN payments p ON p.registration_id = r.registration_id
WHERE r.status = 'Registered'
GROUP BY s.student_id, s.full_name, s.roll_number, s.department, r.registered_on;

DELIMITER $$

-- FUNCTION
CREATE FUNCTION fn_bus_occupancy(p_bus INT) RETURNS INT READS SQL DATA
BEGIN
  DECLARE n INT;
  SELECT COUNT(*) INTO n FROM boardings WHERE bus_id = p_bus AND DATE(boarded_at) = CURDATE();
  RETURN n;
END$$

-- TRIGGER: business rules enforced inside the database
CREATE TRIGGER trg_boarding_rules BEFORE INSERT ON boardings
FOR EACH ROW
BEGIN
  DECLARE v_today INT DEFAULT 0;
  DECLARE v_msg VARCHAR(165);
  IF NOT EXISTS (SELECT 1 FROM registrations WHERE student_id = NEW.student_id AND status = 'Registered') THEN
    SET v_msg = 'Get a bus pass before boarding';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;
  IF fn_bus_occupancy(NEW.bus_id) >= (SELECT capacity FROM buses WHERE bus_id = NEW.bus_id) THEN
    SET v_msg = 'This bus is full';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;
  -- ONE BUS PER STUDENT PER DAY
  SELECT COUNT(*) INTO v_today FROM boardings
    WHERE student_id = NEW.student_id AND DATE(boarded_at) = CURDATE();
  IF v_today > 0 THEN
    SELECT CONCAT('You have already boarded bus ', b.bus_no, ' today. One bus per student per day.')
      INTO v_msg
      FROM boardings x JOIN buses b ON b.bus_id = x.bus_id
      WHERE x.student_id = NEW.student_id AND DATE(x.boarded_at) = CURDATE()
      ORDER BY x.boarded_at DESC LIMIT 1;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
  END IF;
END$$

-- PROCEDURE with TRANSACTION, SAVEPOINT, ROLLBACK, COMMIT
CREATE PROCEDURE sp_register_student(IN p_student INT, IN p_amount DECIMAL(8,2))
BEGIN
  DECLARE v_reg INT;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;

  IF EXISTS (SELECT 1 FROM registrations WHERE student_id = p_student AND status = 'Registered') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'You already have an active bus pass';
  END IF;

  START TRANSACTION;
  SELECT registration_id INTO v_reg FROM registrations
    WHERE student_id = p_student AND status = 'Pending' LIMIT 1;
  IF v_reg IS NULL THEN
    INSERT INTO registrations(student_id) VALUES (p_student);
    SET v_reg = LAST_INSERT_ID();
  END IF;
  SAVEPOINT after_registration;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    ROLLBACK TO SAVEPOINT after_registration;
  ELSE
    INSERT INTO payments(registration_id, amount) VALUES (v_reg, p_amount);
    UPDATE registrations SET status = 'Registered' WHERE registration_id = v_reg;
  END IF;
  COMMIT;

  SELECT status FROM registrations WHERE registration_id = v_reg;
END$$

DELIMITER ;

-- SAMPLE DATA (seed students cannot log in; create your own account in the app)
INSERT INTO drivers(full_name, license_no, phone) VALUES
 ('Ravi Kumar','KA-DL-1001','9990001111'),('Meena Iyer','KA-DL-1002','9990002222'),('Suresh Babu','KA-DL-1003','9990003333'),
 ('Priya Menon','KA-DL-1004','9990004444'),('Anil Reddy','KA-DL-1005','9990005555');
INSERT INTO routes(origin, destination, distance_km) VALUES
 ('Central Campus','Airport Campus',18.5),('Airport Campus','Central Campus',18.5);
INSERT INTO buses(bus_no, capacity, driver_id, route_id, state) VALUES
 ('KA-01-F-2041',40,1,1,'Travelling'),('KA-01-F-2042',40,2,1,'Ready'),
 ('KA-01-F-2043',32,3,2,'Returning'),('KA-01-F-2044',32,4,1,'Started');
INSERT INTO schedules(bus_id, leg, departs, arrives) VALUES
 (1,'Central to Airport','07:00','07:55'),(2,'Central to Airport','08:00','08:55'),
 (3,'Airport to Central','09:00','09:55'),(4,'Central to Airport','12:30','13:25'),
 (1,'Airport to Central','15:00','15:55'),(2,'Airport to Central','16:30','17:25'),
 (3,'Central to Airport','17:30','18:25'),(4,'Airport to Central','19:00','19:55');
INSERT INTO students(full_name, roll_number, department, study_year, email, phone, password_hash) VALUES
 ('Asha Nair','23BCA01','Computer Science',1,'asha@uni.edu','9876500001','seed:seed'),
 ('Karan Shah','23BCA02','Computer Science',1,'karan@uni.edu','9876500002','seed:seed'),
 ('Divya Rao','23BBA03','Management',1,'divya@uni.edu','9876500003','seed:seed'),
 ('Imran Khan','23BSC04','Physics',1,'imran@uni.edu','9876500004','seed:seed'),
 ('Neha Joshi','23BCOM05','Commerce',1,'neha@uni.edu','9876500005','seed:seed');
INSERT INTO registrations(student_id, status) VALUES (1,'Registered'),(2,'Registered'),(3,'Registered');
INSERT INTO payments(registration_id, amount) VALUES (1,1500),(2,1500),(3,1500);
INSERT INTO boardings(student_id, bus_id) VALUES (1,1),(2,1),(3,2);
