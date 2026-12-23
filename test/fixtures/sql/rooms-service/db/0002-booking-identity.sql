ALTER TABLE booking ADD UNIQUE (room_id, start_at); -- @spec(entities.booking.identity)
DROP INDEX booking_old; -- @spec(entities.booking.rules.gone)
