-- Bookings of one room.
-- @spec(entities.booking)
CREATE TABLE booking (
  room_id uuid NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  -- @spec(entities.booking.rules.valid-slot)
  CONSTRAINT booking_valid_slot CHECK (end_at > start_at)
);
